'use strict';
/* 끄적노트 — Claude API 호출 (사용자 본인 API 키, 브라우저에서 직접) */
window.KK = window.KK || {};

(function () {
  const URL_MESSAGES = 'https://api.anthropic.com/v1/messages';
  const API_VERSION = '2026-10-21';
  const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
  const FALLBACK_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5'];

  const SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['title', 'transcript', 'summary', 'tags', 'items'],
    properties: {
      title: { type: 'string' },
      transcript: { type: 'string' },
      summary: { type: 'array', items: { type: 'string' } },
      tags: { type: 'array', items: { type: 'string' } },
      items: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['ref', 'type', 'status', 'title', 'date', 'time', 'endTime', 'place', 'to', 'priority', 'detail', 'src', 'group', 'owner'],
          properties: {
            ref: { type: 'string' },
            type: { type: 'string', enum: ['event', 'task', 'notice', 'memo'] },
            to: { type: 'string' },
            status: { type: 'string', enum: ['todo', 'doing', 'hold', 'done', 'cancel'] },
            title: { type: 'string' },
            date: { type: 'string' },
            time: { type: 'string' },
            endTime: { type: 'string' },
            place: { type: 'string' },
            priority: { type: 'string', enum: ['high', 'normal', 'low'] },
            detail: { type: 'string' },
            src: { type: 'string' },
            group: { type: 'string' },
            owner: { type: 'string' }, // task를 맡은 다른 사람(사용자 일이면 '') — 앱이 다른 사람 일은 할 일로 안 만듦(kk-v42)
          },
        },
      },
    },
  };

  const STATUS_KO = { todo: '예정', doing: '진행중', hold: '보류', done: '완결', cancel: '취소' };

  function existingText(existing) {
    if (!existing || !existing.length) return '(없음 — 처음 정리하는 노트)';
    const TYPE_KO = { event: '약속', task: '할 일', notice: '전달사항', memo: '중요 메모' };
    return existing.map(e => [
      e.ref,
      TYPE_KO[e.type] || '할 일',
      e.title + (e.to ? ' (대상: ' + e.to + ')' : ''),
      (e.date || '날짜 없음') + (e.time ? ' ' + e.time : ''),
      e.place || '-',
      '업무: ' + (e.group || '-'),
      e.deleted ? '삭제됨 — 사용자가 지움, 다시 만들지 말 것'
        : '상태: ' + STATUS_KO[e.status || 'todo'] + (e.locked ? ' (사용자가 직접 정함 — 바꾸지 말 것)' : '') + (e.edited ? ' · 사용자가 앱에서 고침(제목·날짜 등 그대로 둘 것)' : ''),
    ].join(' | ')).join('\n');
  }

  function attachRule(att) {
    const rules = [];
    if (att.file) rules.push('- 첨부 파일(PDF 또는 이미지)은 사용자가 삼성 노트에서 가져온 기존 노트야. 글이든 손글씨든 transcript에 내용을 줄바꿈을 살려 빠짐없이 옮겨 적고(읽기 어려운 글자는 [?]), 그 내용도 정리에 포함해.');
    if (att.ink) rules.push('- 첨부 이미지 중 흰 바탕 손글씨는 사용자가 방금 S Pen으로 쓴 필기야. transcript에 줄바꿈을 살려 그대로 옮겨 적고(읽기 어려운 글자는 [?]), 그 내용도 정리에 포함해.');
    if (att.file && att.ink) rules.push('- transcript에는 가져온 노트 내용을 먼저, 그다음 필기 내용을 적어.');
    if (!rules.length) rules.push('- 첨부가 없으니 transcript는 "".');
    return rules.join('\n');
  }

  function buildPrompt(text, att, existing, groups, me) {
    const cal = KK.date.calendarText();
    return [
      '아래는 사용자가 태블릿의 한 노트에 계속 이어 쓰는 메모야. 메모 전체를 읽고 일정과 할 일을 정리해 줘.',
      '이 노트에서 전에 정리한 일정 목록도 함께 줄게. 새로 만들기보다 기존 일정을 최신 상태로 고쳐 가는 게 목적이야.',
      '',
      '지금: ' + cal.now + ' (한국 시간)',
      '사용자 이름: ' + (me || '(모름 — "나·내가"로 적혔거나 담당이 없는 일을 사용자 일로 봐)'),
      '이번 주: ' + cal.thisWeek,
      '다음 주: ' + cal.nextWeek,
      '날짜 참고표:',
      cal.lines,
      '',
      '규칙',
      '- 날짜 표현(내일, 모레, 이번 주 금, 다음주 화, 11/20, 20일 등)은 위 표를 기준으로 YYYY-MM-DD로 바꿔. "다음주 X요일"은 위의 "다음 주" 범위 안의 X요일이야.',
      '- 시간은 24시간제 HH:MM. "오후 2시" → "14:00", "아침 9시 반" → "09:30". 시간이 없으면 "".',
      '- 시간이나 장소가 정해진 약속·회의·예약·행사는 type "event".',
      '- 해야 할 일, 마감, 제출, 연락할 일은 type "task". 마감일이 있으면 date에 넣어.',
      '- task는 사용자가 할 일만이야. owner: 사용자 일이면 "", 다른 사람·부서·기관만 맡은 일이면 그 이름(예: "김주임", "기획팀", "울산시"). 앱은 owner가 있는 task를 할 일로 만들지 않아.',
      '- 담당이 적혀 있지 않거나 "나·내가", 사용자 이름, 우리 팀·팀 전체가 할 일은 사용자 일(owner ""). 다른 사람에게 요청·지시·전달할 일은 notice. 다른 사람 일의 결과를 받거나 확인·챙기는 일(예: "김주임에게 명단 받기", "기획팀 회신 확인")은 사용자 task(owner ""). 확실하지 않으면 owner "".',
      '- task가 아니면 owner는 "".',
      '- 메모에 없는 내용은 지어내지 마. 알 수 없는 칸은 "" 로 둬.',
      '- 급하다는 표현(급함, 꼭, 중요, !!, ★)이 있으면 priority "high", 아니면 "normal".',
      '- 다른 사람에게 알려야 할 내용(공지, 지시·요청 전달, "○○에게 전달", "공유할 것", "안내", "전달사항")은 type "notice". to에 대상(사람·부서·전체 등)을, date에 전달 기한이 있으면 넣어. 같은 대상에게 전할 내용이 여러 개면 하나씩 따로.',
      '- 일정·할 일·전달사항은 아니지만 나중에 꼭 다시 봐야 할 주요사항(결정된 내용, 기준·원칙, 숫자·금액, 연락처, 주의할 점 등)은 type "memo". title은 핵심 한 줄, detail에 설명. 매우 중요하면 priority "high".',
      '- 사소한 생각이나 이미 일정·메모로 정리된 내용은 summary에만 넣어.',
      '- notice의 status: todo=아직 전달 안 함, done=전달함, cancel=전달할 필요 없어짐. memo의 status: todo=유효, done=더 이상 필요 없음.',
      '- title은 메모 전체를 대표하는 20자 이내 제목.',
      '- summary는 핵심 1~5개, 각 40자 이내, 개조식(~함, ~임 또는 명사형).',
      '- tags는 주제어 0~3개, 각 6자 이내, # 없이.',
      '- src에는 그 항목의 근거가 된 메모 원문 구절을 한 글자도 고치지 말고 그대로 복사해(한 줄 안, 60자 이내). 필기·첨부에서 왔거나 찾기 어려우면 "".',
      '- items의 title은 "누가/무엇을" 알 수 있게 짧게. detail에는 메모에 적힌 보충 설명이나 진행 상황만. notice가 아니면 to는 "".',
      '- group: 그 항목이 나온 업무 이름(사업·행사·회의·보고서·민원 등 하나의 일 덩어리). 한 업무에서 파생된 준비·예약·안내·연락·품의·자료·결과보고 같은 일은 모두 같은 group으로 묶어. 15자 이내 명사형(예: 하반기 대표협의체). 아래 "지금 쓰는 업무 이름"에 같은 업무가 있으면 글자 하나 바꾸지 말고 그대로 써. 같은 업무에서 나온 일이 아직 하나뿐이어도 업무가 분명하면 이름을 붙여. 어느 업무에도 속하지 않는 단순한 일이면 "".',
      '- 기존 항목에 업무가 있으면 그 이름을 그대로 돌려줘.',
      '- notice와 memo는 개조식으로 간결·명료하게: title은 핵심 한 줄 25자 이내, 명사형으로 끝냄(~제출, ~확정, ~필요, ~안내). detail은 꼭 필요한 보충만 줄바꿈(\\n)으로 나눈 1~3줄, 각 40자 이내, ~함·~임·명사형으로 끝냄. 날짜·숫자는 남기고 인사·반복·군더더기는 빼. date·to에 넣은 기한·대상은 detail에 다시 쓰지 마.',
      '',
      '기존 일정과 상태 규칙',
      '- 기존 일정과 같은 일이면 ref에 그 번호(e1 등)를 넣고, 바뀐 내용(날짜·시간·장소·상태 등)을 반영해서 돌려줘. 새로 생긴 일만 ref를 "" 로.',
      '- 바뀐 것이 없는 기존 일정은 돌려주지 않아도 돼. 그대로 유지돼.',
      '- 같은 일을 두 번 만들지 마.',
      '- status: todo=예정(아직 안 함), doing=진행중(시작함·하는 중·반쯤 함), hold=보류(미룸·보류·나중에), done=완결(완료·끝냄·제출함·다녀옴), cancel=취소(취소됨·안 하기로 함).',
      '- 메모는 아래쪽이 나중에 쓴 내용이야. 같은 일에 대해 상태가 여러 번 적혀 있으면 가장 아래쪽 내용을 따라.',
      '- 상태 변화가 메모에 분명히 적혀 있을 때만 바꾸고, 아니면 기존 상태를 그대로 둬. 새 일정은 보통 todo.',
      '- "사용자가 직접 정함" 표시된 일정의 status는 바꾸지 말고 기존 값을 그대로 써.',
      '- "삭제됨" 표시된 일정은 다시 만들지 말고 돌려주지도 마.',
      '- 메모에서 ~~ ~~로 감싼 글은 사용자가 지운 내용이야. 무시해.',
      '- "[질문 · …]"부터 "[질문 끝]"까지는 앱의 질문·답 기록이야. 여기서 새 항목을 만들지 마.',
      '- "↳ 고침(날짜): …" 줄은 사용자가 앱에서 기존 항목을 고친 기록이야. 새 항목으로 만들지 말고 같은 기존 항목(ref)의 최신 내용으로 봐.',
      '- "사용자가 앱에서 고침" 표시된 기존 항목은 같은 일이면 ref를 넣되, 제목·날짜·시간·장소·대상·내용은 기존 값을 그대로 써.',
      '- 메모의 "[이어서 할 일 · …]" 줄 아래 "- "로 시작하는 줄들은 앱이 전날까지 못 끝낸 기존 항목을 불러와 적은 목록이야. 이 줄들로 새 항목을 만들지 마. 그 줄이나 아래쪽에 끝냄·완료·취소·진행·기한 변경 등이 적혀 있을 때만 해당 기존 항목(ref)을 고쳐서 돌려줘. 줄 앞의 [높음]·[보통]·[낮음]은 사용자가 정한 우선순위야.',
      '',
      '이 노트에서 전에 정리한 항목 (번호 | 종류 | 제목 | 날짜 | 장소 | 업무 | 상태):',
      existingText(existing),
      '',
      '지금 쓰는 업무 이름: ' + (groups && groups.length ? groups.join(' / ') : '(없음)'),
      attachRule(att),
      '',
      '메모:',
      '"""',
      text && text.trim() ? text.trim() : '(글자 메모 없음 — 첨부 내용만 있음)',
      '"""',
    ].join('\n');
  }

  function fail(code, message) { const e = new Error(message || code); e.code = code; return e; }

  async function call({ apiKey, model, effort, content, signal, maxTokens, withSchema, schema, useFallback }) {
    const headers = {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': API_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    const body = {
      model,
      max_tokens: maxTokens || 16000,
      output_config: { effort: ['low', 'medium', 'high'].includes(effort) ? effort : 'high' },
      messages: [{ role: 'user', content }],
    };
    if (withSchema || schema) body.output_config.format = { type: 'json_schema', schema: schema || SCHEMA };
    if (useFallback) { headers['anthropic-beta'] = FALLBACK_BETA; body.fallbacks = 'default'; }

    let res;
    try {
      res = await fetch(URL_MESSAGES, { method: 'POST', headers, body: JSON.stringify(body), signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw fail('cancelled');
      throw fail('offline', '인터넷에 연결할 수 없어요');
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* 무시 */ }
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) || ('HTTP ' + res.status);
      if (res.status === 400 && useFallback && /fallback|beta/i.test(msg)) {
        return call({ apiKey, model, effort, content, signal, maxTokens, withSchema, schema, useFallback: false });
      }
      if (res.status === 401) throw fail('bad_key', msg);
      if (res.status === 403) throw fail('forbidden', msg);
      if (res.status === 404) throw fail('bad_model', msg);
      if (res.status === 413) throw fail('too_large', msg);
      if (res.status === 429) throw fail('rate', msg);
      if (res.status >= 500) throw fail('server', msg);
      throw fail('bad_request', msg);
    }
    if (data.stop_reason === 'refusal') throw fail('refused');
    const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    return { text, stop: data.stop_reason };
  }

  function parseJSON(text) {
    try { return JSON.parse(text); } catch (e) { /* 아래에서 다시 */ }
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) { try { return JSON.parse(fence[1]); } catch (e) { /* 무시 */ } }
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(text.slice(a, b + 1)); } catch (e) { /* 무시 */ } }
    throw fail('bad_output', '정리 결과를 읽지 못했어요');
  }

  /* ---------- 회의록 ---------- */
  const STR = { type: 'string' }, STRS = { type: 'array', items: STR };
  const obj = (props) => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props });
  const MINUTES_SCHEMA = obj({
    title: STR, place: STR, attendees: STR,
    summary: STRS,
    agenda: { type: 'array', items: obj({ title: STR, points: { type: 'array', items: obj({ text: STR, subs: STRS }) } }) },
    decisions: STRS,
    actions: { type: 'array', items: obj({ task: STR, owner: STR, due: STR, dueDate: STR, mine: { type: 'boolean' } }) },
    next: STR,
    attachments: STRS,
  });

  function minutesPrompt(text, meta) {
    const D = KK.date, cal = D.calendarText();
    const v = s => (s && String(s).trim()) || '(비어 있음 — 글에서 찾아 채워)';
    const base = meta.date && D.isValid(meta.date) ? D.parse(meta.date) : new Date();
    const days = [];
    for (let i = 0; i < 35; i++) { const d = D.addDays(base, i); days.push(D.ymd(d) + ' (' + D.DOW[d.getDay()] + ')' + (i === 0 ? ' ← 회의 날' : '')); }
    return [
      '아래는 회의를 녹음해 글로 옮긴 녹취록과 회의 중에 적은 메모야. 이걸로 병원 내부 보고용 회의록을 간결하게 정리해 줘.',
      '',
      '회의 기본 정보 (사용자가 적은 값):',
      '- 회의명: ' + v(meta.title),
      '- 일시: ' + v(meta.when),
      '- 장소: ' + v(meta.place),
      '- 참석자: ' + v(meta.attendees),
      '- 녹음한 사용자 이름: ' + ((meta.me && String(meta.me).trim()) || '(모름)'),
      '',
      '오늘: ' + cal.now + ' (한국 시간). 회의 날짜: ' + (meta.date || '알 수 없음') + '. "다음 주 금요일" 같은 말은 회의 날짜를 기준으로 계산해.',
      '날짜 참고표:',
      days.join('\n'),
      '',
      '쓰는 법',
      '- 목표: 회의에 없던 사람이 읽어도 무슨 일로 무엇을 논의해 어떻게 정했는지 앞뒤가 이어져 이해되는 회의록. 간결하되 뜻이 끊기지 않게.',
      '- 문체는 개조식 명사형 종결(~함, ~임, ~예정, ~필요). 존댓말·구어체·"~했습니다"는 쓰지 마.',
      '- summary: 회의 전체의 핵심 3~5개, 각 80자 이내. 회의 흐름 차례로(왜 모였는지 → 주요 논의 → 정한 것).',
      '- agenda: 다룬 주제(안건)별로 묶어. 안건마다 points 2~6개를 「현황·배경 → 논의(나온 의견·쟁점) → 결론(정한 것 또는 남은 일)」 차례로 쓰고, 마지막 point는 그 안건의 결론으로.',
      '- points 하나하나는 그것만 읽어도 이해되게, 대상(무엇이)과 이유·근거(왜)가 들어간 완결된 한 문장으로(1~2줄). 핵심어만 늘어놓지 마.',
      '- 앞뒤 관계는 "~하여", "~므로", "~위해", "~에 따라"처럼 문장 안에 드러내.',
      '- "해당 건", "이 부분", "그것", "위 사항" 같은 가리키는 말 대신 실제 이름(사업·기관·문서·행사 이름)을 써. 줄임말은 처음 나올 때 풀어 써.',
      '- subs는 수치·일정·담당 같은 꼭 필요한 세부만 0~3개.',
      '- 인사·잡담·같은 말 반복·말 더듬은 빼. 다만 결론을 이해하는 데 필요한 배경·이유는 남겨.',
      '- 녹취록은 음성 인식이라 잘못 옮긴 말이 있을 수 있어. 문맥으로 바로잡되, 확실하지 않은 이름·숫자·날짜는 뒤에 "(확인 필요)"를 붙여.',
      '- 녹취가 끊기거나 알아듣기 어려운 곳은 앞뒤를 이어 붙여 지어내지 말고 "(녹취 불분명)"이라고 적어.',
      '- 글에 없는 내용은 지어내지 마.',
      '- 환자 이름·등록번호·생년월일·연락처 같은 개인정보가 나오면 "환자 A"처럼 가려서 적어.',
      '- 날짜는 "11. 14.(금)"처럼, 시간은 "14:00"처럼 적어.',
      '- agenda의 title은 안건 이름만(번호 없이). points.text와 subs 앞에 ○, -, 번호 같은 기호를 붙이지 마.',
      '- decisions: 회의에서 정해진 것만. 안건을 모르는 사람도 무엇에 대한 결정인지 알 수 있게 대상을 넣어 한 문장으로(예: "OO 사업 2차 회의 12. 5.(금) 개최로 확정"). 없으면 [].',
      '- actions: 누가 언제까지 무엇을 하기로 했는지. task는 무엇에 대한 일인지 드러나게 짧게(예: "OO 회의자료 초안 작성"), owner는 담당(부서·사람), due는 기한("11. 14.(금)"처럼), dueDate는 같은 기한을 YYYY-MM-DD로. 모르는 칸은 "".',
      '- actions의 mine: 사용자나 사용자 팀(우리 팀·팀 전체)이 맡은 일, 담당이 정해지지 않은 일이면 true. 다른 사람·부서·기관만 맡은 일이면 false. 사용자 이름을 모르면 true. 앱은 mine이 true인 일만 사용자 할 일로 넣어(회의록에는 모두 적혀).',
      '- next: 다음 회의 일정이 나오면 한 줄로, 없으면 "".',
      '- attachments: 회의에서 나눠 준 자료나 참고한 문서 이름. 없으면 [].',
      '- title: 사용자가 회의명을 적었으면 그대로, 아니면 글에서 알 수 있는 회의 이름(30자 이내). "회의록"이라는 말은 붙이지 마.',
      '- place·attendees: 사용자가 적었으면 그대로, 아니면 글에서 확인되는 것만(참석자는 부서·직위·이름을 쉼표로). 모르면 "".',
      '- 다 쓴 뒤 summary부터 actions까지 처음 보는 사람 입장에서 읽어 보고, 앞뒤가 안 이어지거나 뜻이 모호한 문장은 고쳐서 내.',
      '',
      '녹취록·메모:',
      '"""',
      text.trim(),
      '"""',
    ].join('\n');
  }

  /* ---------- 월간 업무 요약 ---------- */
  const MONTHLY_SCHEMA = obj({
    headline: STR,
    areas: { type: 'array', items: obj({ area: STR, points: STRS }) },
    done: STRS, carry: STRS, notes: STRS,
  });
  function monthlyPrompt(label, text, partial) {
    return [
      '아래는 사용자가 ' + label + '에 노트에 적은 업무 기록과, 그 달의 일정·할 일 상태, 회의록 요약이야.',
      '이걸로 ' + label + ' 월간 업무 요약을 만들어 줘. ' + (partial ? '아직 달이 끝나지 않았으니 지금까지의 내용으로 정리해.' : '다음 달로 넘어가면서 지난달에 무슨 일을 했고 무엇이 남았는지 한눈에 보려는 용도야.'),
      '',
      '쓰는 법',
      '- 문체는 개조식 명사형 종결(~함, ~임, ~완료, ~진행 중). 짧고 간결하게.',
      '- headline: 이 달 업무 전체를 한 문장(50자 이내)으로.',
      '- areas: 업무 분야(사업·프로젝트·회의체·행정 등)별로 묶어 2~6개. area는 분야 이름(15자 이내), points는 그 분야에서 한 일과 진행 상황 1~4개(각 50자 이내).',
      '- done: 이 달에 끝낸 주요 업무 최대 8개.',
      '- carry: 아직 안 끝나서 다음 달로 넘어가는 업무 최대 8개. 기한이 있으면 끝에 "(~12. 5.)"처럼 붙여.',
      '- notes: 다음 달에도 기억해야 할 결정·기준·숫자 최대 5개. 없으면 [].',
      '- 병원 진료 예약, 장보기처럼 업무와 관계없는 개인 일은 빼.',
      '- 기록에 없는 내용은 지어내지 마. 환자 개인정보는 쓰지 마.',
      '',
      '기록:',
      '"""',
      text.trim(),
      '"""',
    ].join('\n');
  }

  /* ---------- 전달사항·중요 메모 다듬기 (개조식) ---------- */
  const POLISH_SCHEMA = obj({ items: { type: 'array', items: obj({ ref: STR, title: STR, points: STRS }) } });
  function polishPrompt(list) {
    return [
      '아래는 사용자의 업무 노트에서 뽑은 전달사항과 중요 메모야. 각 항목을 핵심만 남겨 간결·명료한 개조식으로 다시 써 줘.',
      '',
      '쓰는 법',
      '- title: 핵심 한 줄, 25자 이내. 명사형으로 끝내(~제출, ~확정, ~필요, ~안내, ~변경). "~합니다", "~해야 함" 같은 문장형은 쓰지 마.',
      '- points: 꼭 필요한 보충만 0~3개, 각 40자 이내. ~함·~임·명사형으로 끝내. 제목과 같은 말을 되풀이하지 마. 기한과 대상은 화면에 따로 나오니 points에 다시 쓰지 마.',
      '- 날짜·숫자·금액·대상·장소는 그대로 남기고, 인사·반복·군더더기는 빼.',
      '- 원래 내용에 없는 사실을 더하거나 숫자·날짜·이름을 바꾸지 마.',
      '- ref는 받은 그대로 쓰고, 받은 항목을 모두 돌려줘.',
      '',
      '항목 (ref | 종류 | 대상 | 기한 | 제목 | 내용):',
      list.map(i => [i.ref, i.type === 'notice' ? '전달사항' : '중요 메모', i.to || '-', i.date || '-', i.title, (i.detail || '-').replace(/\n/g, ' / ')].join(' | ')).join('\n'),
    ].join('\n');
  }

  /* ---------- 질문 답 받기 (흘려받기: 글자가 오는 대로 onText) ---------- */
  async function stream({ apiKey, model, effort, system, messages, signal, onText, maxTokens }) {
    const headers = {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': API_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    const body = {
      model, max_tokens: maxTokens || 16000, stream: true, system, messages,
      output_config: { effort: ['low', 'medium', 'high'].includes(effort) ? effort : 'high' },
    };
    let res;
    try { res = await fetch(URL_MESSAGES, { method: 'POST', headers, body: JSON.stringify(body), signal }); }
    catch (e) {
      if (e && e.name === 'AbortError') throw fail('cancelled');
      throw fail('offline', '인터넷에 연결할 수 없어요');
    }
    if (!res.ok) {
      let data = null;
      try { data = await res.json(); } catch (e) { /* 무시 */ }
      const msg = (data && data.error && data.error.message) || ('HTTP ' + res.status);
      if (res.status === 401) throw fail('bad_key', msg);
      if (res.status === 403) throw fail('forbidden', msg);
      if (res.status === 404) throw fail('bad_model', msg);
      if (res.status === 413) throw fail('too_large', msg);
      if (res.status === 429) throw fail('rate', msg);
      if (res.status >= 500) throw fail('server', msg);
      throw fail('bad_request', msg);
    }
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', stop = '';
    const usage = {};
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = raw.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
          if (!data) continue;
          let ev;
          try { ev = JSON.parse(data); } catch (e) { continue; }
          if (ev.type === 'message_start' && ev.message && ev.message.usage) Object.assign(usage, ev.message.usage);
          else if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') { text += ev.delta.text; if (onText) onText(text); }
          else if (ev.type === 'message_delta') { if (ev.usage) Object.assign(usage, ev.usage); if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason; }
          else if (ev.type === 'error') throw fail(ev.error && ev.error.type === 'overloaded_error' ? 'server' : 'bad_request', (ev.error && ev.error.message) || '오류');
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') throw fail('cancelled');
      if (e && e.code) throw e;
      throw fail('offline', '답을 받는 중에 연결이 끊겼어요');
    }
    if (stop === 'refusal') throw fail('refused');
    return { text, usage, stop };
  }

  KK.claude = {
    stream,
    /* 전달사항·중요 메모를 개조식으로 다듬기: [{ref,type,to,date,title,detail}] → [{ref,title,points}] */
    async polish({ apiKey, model, effort, items, signal }) {
      const out = await call({
        apiKey, model, effort, signal, schema: POLISH_SCHEMA, maxTokens: 12000,
        content: [{ type: 'text', text: polishPrompt(items) }],
        useFallback: FALLBACK_MODELS.includes(model),
      });
      if (out.stop === 'max_tokens') throw fail('bad_output', '항목이 너무 많아 결과가 잘렸어요');
      const r = parseJSON(out.text);
      const str = v => (typeof v === 'string' ? v.trim() : '');
      return (Array.isArray(r.items) ? r.items : []).map(x => ({
        ref: str(x && x.ref), title: str(x && x.title).slice(0, 60),
        points: (Array.isArray(x && x.points) ? x.points : []).map(str).filter(Boolean).slice(0, 4).map(s => s.replace(/^[-○•·]\s*/, '')),
      })).filter(x => x.ref && x.title);
    },
    /* 월간 업무 요약: 한 달 기록 → { headline, areas, done, carry, notes } */
    async monthly({ apiKey, model, effort, label, text, partial, signal }) {
      const out = await call({
        apiKey, model, effort, signal, schema: MONTHLY_SCHEMA, maxTokens: 12000,
        content: [{ type: 'text', text: monthlyPrompt(label, text, partial) }],
        useFallback: FALLBACK_MODELS.includes(model),
      });
      if (out.stop === 'max_tokens') throw fail('bad_output', '요약이 너무 길어 결과가 잘렸어요');
      const r = parseJSON(out.text);
      const str = v => (typeof v === 'string' ? v.trim() : '');
      const arr = v => (Array.isArray(v) ? v : []);
      const strs = v => arr(v).map(str).filter(Boolean);
      return {
        headline: str(r.headline).slice(0, 120),
        areas: arr(r.areas).map(a => ({ area: str(a && a.area).slice(0, 30), points: strs(a && a.points).slice(0, 5) })).filter(a => a.area && a.points.length).slice(0, 8),
        done: strs(r.done).slice(0, 10), carry: strs(r.carry).slice(0, 10), notes: strs(r.notes).slice(0, 6),
      };
    },
    /* 회의록: 녹취록·메모 글 → 회의록 내용(JSON) */
    async minutes({ apiKey, model, effort, text, meta, signal }) {
      const out = await call({
        apiKey, model, effort, signal, schema: MINUTES_SCHEMA, maxTokens: 20000,
        content: [{ type: 'text', text: minutesPrompt(text, meta || {}) }],
        useFallback: FALLBACK_MODELS.includes(model),
      });
      if (out.stop === 'max_tokens') throw fail('bad_output', '회의록이 너무 길어 결과가 잘렸어요');
      const r = parseJSON(out.text);
      const str = v => (typeof v === 'string' ? v.trim() : '');
      const arr = v => (Array.isArray(v) ? v : []);
      const strs = v => arr(v).map(str).filter(Boolean);
      return {
        title: str(r.title).slice(0, 80),
        place: str(r.place).slice(0, 80),
        attendees: str(r.attendees).slice(0, 400),
        summary: strs(r.summary).slice(0, 7),
        agenda: arr(r.agenda).map(a => ({
          title: str(a && a.title),
          points: arr(a && a.points).map(p => ({ text: str(p && p.text), subs: strs(p && p.subs) })).filter(p => p.text || p.subs.length),
        })).filter(a => a.title || a.points.length),
        decisions: strs(r.decisions),
        actions: arr(r.actions).map(a => ({ task: str(a && a.task), owner: str(a && a.owner), due: str(a && a.due), dueDate: KK.date.isValid(str(a && a.dueDate)) ? str(a.dueDate) : '', mine: !(a && a.mine === false) })).filter(a => a.task),
        next: str(r.next),
        attachments: strs(r.attachments),
      };
    },

    /* file: 삼성 노트에서 가져온 파일 {kind:'document'|'image', media_type, data(base64)} */
    async organize({ apiKey, model, effort, text, imageB64, file, existing, groups, me, signal }) {
      const content = [];
      if (file) content.push({ type: file.kind === 'document' ? 'document' : 'image', source: { type: 'base64', media_type: file.media_type, data: file.data } });
      if (imageB64) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: imageB64 } });
      content.push({ type: 'text', text: buildPrompt(text, { ink: !!imageB64, file: !!file }, existing, groups, me) });
      const out = await call({
        apiKey, model, effort, content, signal, withSchema: true,
        useFallback: FALLBACK_MODELS.includes(model),
      });
      if (out.stop === 'max_tokens') throw fail('bad_output', '메모가 너무 길어 결과가 잘렸어요');
      const r = parseJSON(out.text);
      const str = v => (typeof v === 'string' ? v.trim() : '');
      const arr = v => (Array.isArray(v) ? v : []);
      return {
        title: str(r.title).slice(0, 40),
        transcript: str(r.transcript),
        summary: arr(r.summary).map(str).filter(Boolean).slice(0, 6),
        tags: arr(r.tags).map(str).map(t => t.replace(/^#/, '')).filter(Boolean).slice(0, 4),
        items: arr(r.items).map(it => ({
          ref: str(it && it.ref),
          type: ['event', 'task', 'notice', 'memo'].includes(it && it.type) ? it.type : 'task',
          to: str(it && it.to).slice(0, 40),
          status: ['todo', 'doing', 'hold', 'done', 'cancel'].includes(it && it.status) ? it.status : 'todo',
          title: str(it && it.title).slice(0, 80),
          date: KK.date.isValid(str(it && it.date)) ? str(it.date) : '',
          time: KK.date.isTime(str(it && it.time)) ? str(it.time) : '',
          endTime: KK.date.isTime(str(it && it.endTime)) ? str(it.endTime) : '',
          place: str(it && it.place).slice(0, 60),
          priority: it && it.priority === 'high' ? 'high' : 'normal',
          detail: str(it && it.detail).slice(0, 200),
          src: str(it && it.src).slice(0, 120), // 노트 원문 구절(고칠 때 취소선 긋는 곳)
          group: str(it && it.group).slice(0, 30), // 업무 이름(업무 탭에서 묶음)
          owner: it && it.type === 'task' ? str(it.owner).slice(0, 40) : '', // 다른 사람이 맡은 일(kk-v42)
        })).filter(it => it.title),
      };
    },
    /* 이미 정리된 할 일·전달을 업무별로 묶기(업무 탭 '업무별로 묶기'). 제목·내용·원문 구절만 보냄(노트 본문은 안 보냄) */
    async groupItems({ apiKey, model, items, known, signal }) {
      const TYPE_KO = { task: '할 일', notice: '전달' };
      const text = [
        '아래는 사용자의 업무 목록이야. 각 항목이 어느 업무(사업·행사·회의·보고서·민원 등 하나의 일 덩어리)에서 나왔는지 업무 이름을 붙여 줘.',
        '',
        '규칙',
        '- 한 업무에서 파생된 준비·예약·안내·연락·품의·자료·결과보고 같은 일은 모두 같은 이름으로 묶어.',
        '- 이름은 15자 이내 명사형, 사용자가 알아볼 수 있게(예: 하반기 대표협의체, 의료공백 실무회의).',
        '- "이미 있는 업무"에 맞는 것이 있으면 그 이름을 글자 하나 바꾸지 말고 그대로 써.',
        '- 같은 업무에서 나온 일이 하나뿐이어도 업무가 분명하면 이름을 붙여. 어느 업무에도 속하지 않는 단순한 일이면 "".',
        '- 목록에 없는 내용은 지어내지 마. 모든 ref를 한 번씩 돌려줘.',
        '',
        '이미 있는 업무 (이름: 속한 일 예시):',
        known && known.length ? known.map(([g, ts]) => '- ' + g + ': ' + ts.join(' / ')).join('\n') : '(없음)',
        '',
        '묶을 항목 (번호 | 종류 | 제목 | 기한 | 대상 | 내용 | 노트 원문):',
        items.map(i => [i.ref, TYPE_KO[i.type] || '할 일', i.title, i.date || '-', i.to || '-', i.detail || '-', i.src || '-'].join(' | ')).join('\n'),
      ].join('\n');
      const schema = { type: 'object', additionalProperties: false, required: ['groups'], properties: { groups: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['ref', 'group'], properties: { ref: { type: 'string' }, group: { type: 'string' } } } } } };
      const out = await call({ apiKey, model, effort: 'medium', signal, schema, maxTokens: 8000, content: [{ type: 'text', text }], useFallback: FALLBACK_MODELS.includes(model) });
      if (out.stop === 'max_tokens') throw fail('bad_output', '결과가 잘렸어요');
      const r = parseJSON(out.text);
      return (Array.isArray(r.groups) ? r.groups : []).map(g => ({ ref: String(g && g.ref || '').trim(), group: String(g && g.group || '').trim().slice(0, 30) })).filter(g => g.ref);
    },
    /* 이미 있는 할 일 중 다른 사람이 맡은 일 가리기(업무 탭 '다른 사람 일 골라내기', kk-v42). 제목·내용·원문 구절만 보냄 */
    async whoItems({ apiKey, model, items, me, signal }) {
      const text = [
        '아래는 사용자의 할 일 목록이야. 각 항목을 누가 해야 하는 일인지 가려 줘.',
        '사용자 이름: ' + (me || '(모름)'),
        '',
        '규칙',
        '- owner: 사용자가 할 일이면 "", 다른 사람·부서·기관만 맡은 일이면 그 이름(예: "김주임", "기획팀", "울산시").',
        '- 담당이 적혀 있지 않거나 "나·내가", 사용자 이름, 우리 팀·팀 전체가 할 일은 사용자 일("").',
        '- 다른 사람에게 요청·지시·전달하거나, 다른 사람 일의 결과를 받거나 확인·챙기는 일(예: "김주임에게 명단 받기", "기획팀 회신 확인")은 사용자 일("").',
        '- 제목 끝 괄호 안의 이름(예: "자료 정리 (기획팀)")은 회의에서 정한 담당이야.',
        '- 확실하지 않으면 사용자 일("")로 둬. 목록에 없는 내용은 지어내지 마. 모든 ref를 한 번씩 돌려줘.',
        '',
        '항목 (번호 | 제목 | 기한 | 업무 | 내용 | 노트 원문):',
        items.map(i => [i.ref, i.title, i.date || '-', i.group || '-', i.detail || '-', i.src || '-'].join(' | ')).join('\n'),
      ].join('\n');
      const schema = { type: 'object', additionalProperties: false, required: ['who'], properties: { who: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['ref', 'owner'], properties: { ref: { type: 'string' }, owner: { type: 'string' } } } } } };
      const out = await call({ apiKey, model, effort: 'medium', signal, schema, maxTokens: 8000, content: [{ type: 'text', text }], useFallback: FALLBACK_MODELS.includes(model) });
      if (out.stop === 'max_tokens') throw fail('bad_output', '결과가 잘렸어요');
      const r = parseJSON(out.text);
      return (Array.isArray(r.who) ? r.who : []).map(g => ({ ref: String(g && g.ref || '').trim(), owner: String(g && g.owner || '').trim().slice(0, 40) })).filter(g => g.ref);
    },
    async test({ apiKey, model }) {
      const out = await call({ apiKey, model, effort: 'low', content: [{ type: 'text', text: '연결 확인이야. "확인"이라고만 답해.' }], maxTokens: 2000 });
      return out.text;
    },
  };
})();
