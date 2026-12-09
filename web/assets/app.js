// 由 webapp/static/index.html 拆出，逻辑不变
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let busy = false;
const SPECIMENS = ['昆明站片区酒店近期游客主要抱怨什么？','北辰片区酒店近期游客主要抱怨什么？','石林景区周边民宿最近的负面评论有变化吗？','哪个片区的问题最集中？'];

/* ---------- 侧边栏 ---------- */
async function loadOverview(){
  try{
    const d = await (await fetch('/api/overview')).json();
    $('#kpiTotal').textContent = d.total;
    $('#kpiNeg').textContent = d.negative;
    const max = Math.max(...d.objects.map(o => o.ratio));
    $('#objList').innerHTML = d.objects.map(o => `
      <div class="obj" data-name="${esc(o.name)}">
        <span class="name">${esc(o.name)}</span>
        <span class="bar"><i style="width:${(o.ratio / max * 100).toFixed(1)}%"></i></span>
        <span class="pct">${o.ratio}%</span>
      </div>`).join('');
    document.querySelectorAll('.obj').forEach(el => {
      el.addEventListener('click', () => {
        if (busy) return;
        $('#q').value = el.dataset.name + '近期游客主要抱怨什么？';
        $('#composer').requestSubmit();
      });
    });
  }catch(e){ console.error(e); }
}

/* ---------- 轨迹渲染 ---------- */
function clearTrace(){
  $('#trace').innerHTML = '';
}
/* 高亮“当前正在执行”的节点：只让最后一个节点处于 active */
function markActive(el){
  document.querySelectorAll('.ti.active').forEach(n => n.classList.remove('active'));
  if(el) el.classList.add('active');
}
function traceNode(id, dotKind, titleHtml, sub){
  const el = document.createElement('div');
  el.className = 'ti'; el.id = id;
  el.innerHTML = `
    <span class="ti-dot ${dotKind}"></span>
    <div class="ti-top"><span class="ti-title">${titleHtml}</span>
      <span class="ti-sub">${esc(sub || '')}</span></div>
    <div class="ti-body"></div>`;
  $('#trace').appendChild(el);
  markActive(el);
  return el;
}
function kvHtml(obj){
  return Object.entries(obj || {}).map(([k, v]) => {
    const val = typeof v === 'string' ? v : JSON.stringify(v, null, 0);
    return `<div class="kv"><span>${esc(k)}</span><code>${esc(val)}</code></div>`;
  }).join('');
}

/* ---------- 对话渲染 ---------- */
function addUser(text, at){
  const el = document.createElement('div');
  el.className = 'msg user';
  el.innerHTML = `<div><div class="bubble">${esc(text)}</div>
    <div class="meta" style="text-align:right">你 · ${at}</div></div>`;
  $('#messages').appendChild(el);
  scrollDown();
}
function addBot(){
  const el = document.createElement('div');
  el.className = 'msg bot';
  el.innerHTML = `<div style="max-width:86%">
      <div class="bubble"><span class="thinking"><i></i><i></i><i></i></span></div>
      <div class="meta"></div></div>`;
  $('#messages').appendChild(el);
  scrollDown();
  return el;
}
function scrollDown(){
  const box = $('#messages');
  box.scrollTop = box.scrollHeight;
}
function typewrite(el, text){
  return new Promise(resolve => {
    let i = 0;
    const step = Math.max(1, Math.round(text.length / 90));
    const t = setInterval(() => {
      i = Math.min(text.length, i + step);
      el.textContent = text.slice(0, i);
      scrollDown();
      if (i >= text.length){ clearInterval(t); resolve(); }
    }, 16);
  });
}

/* ---------- 发送 ---------- */
async function ask(question){
  const at = new Date().toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'});
  addUser(question, at);
  const botEl = addBot();
  clearTrace();
  $('#traceHint').textContent = '运行中…';
  $('#sLlm').textContent = '0';
  $('#sTool').textContent = '0';
  $('#sTok').textContent = '0';
  $('#sTime').textContent = '—';
  setBusy(true);

  let answerText = '', evidence = [];
  const pending = {};

  try{
    const res = await fetch('/api/chat/stream', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({question})
    });
    if(!res.ok) throw new Error('HTTP ' + res.status);

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';

    while(true){
      const {done, value} = await reader.read();
      if(done) break;
      buf += dec.decode(value, {stream:true});
      const blocks = buf.split('\n\n');
      buf = blocks.pop();

      for(const block of blocks){
        const line = block.split('\n').find(l => l.startsWith('data:'));
        if(!line) continue;
        const raw = line.slice(5).trim();
        if(raw === '[DONE]') continue;

        let ev;
        try{ ev = JSON.parse(raw); }catch(e){ continue; }

        if(ev.type === 'start'){
          const b = $('#badge');
          if(ev.mode === 'live'){
            b.classList.add('live');
            $('#badgeText').textContent = '真实模型 · ' + ev.model;
          }else{
            b.classList.remove('live');
            $('#badgeText').textContent = 'Mock 演示模式 · 未配置 API key';
          }
        }
        else if(ev.type === 'plan'){
          traceNode('ti-plan-' + ev.round, 'plan',
            '<code>规划</code>', '第 ' + ev.round + ' 轮')
            .querySelector('.ti-body').innerHTML =
            `<div class="kv"><span>判断</span><code>${esc(ev.text)}</code></div>`;
        }
        else if(ev.type === 'thinking'){
          traceNode('ti-think-' + ev.round, 'call',
            '<code>思考中</code>' + '<span class="thinking"><i></i><i></i><i></i></span>',
            '第 ' + ev.round + ' 轮');
        }
        else if(ev.type === 'tool_call'){
          const think = document.getElementById('ti-think-' + ev.round);
          if(think){
            think.remove();
          }
          const id = 'ti-call-' + ev.round + '-' + ev.tool;
          const node = traceNode(id, 'call', '调用 <code>' + esc(ev.tool) + '</code>',
            '第 ' + ev.round + ' 轮');
          node.querySelector('.ti-body').innerHTML = kvHtml(ev.args);
          pending[ev.round + ev.tool] = node;
          $('#traceHint').textContent = '工具执行中…';
        }
        else if(ev.type === 'tool_result'){
          const key = ev.round + ev.tool;
          const node = pending[key];
          const isErr = ev.result && ev.result.error;
          const html = `<div class="res ${isErr ? 'err' : ''}">${esc(JSON.stringify(ev.result))}</div>`;
          if(node){
            node.querySelector('.ti-dot').className = 'ti-dot result';
            node.querySelector('.ti-body').insertAdjacentHTML('beforeend', html);
            markActive(node);
            delete pending[key];
          }else{
            traceNode('ti-res-' + key, 'result', '结果 <code>' + esc(ev.tool) + '</code>', '')
              .querySelector('.ti-body').innerHTML = html;
          }
          if(ev.result && ev.result.sample_ids) evidence = ev.result.sample_ids;
          $('#traceHint').textContent = '结果已回喂模型…';
        }
        else if(ev.type === 'answer'){
          const thinkLast = document.getElementById('ti-think-' + ev.round);
          if(thinkLast) thinkLast.remove();
          traceNode('ti-ans', 'answer', '<code>生成回答</code>', '第 ' + ev.round + ' 轮');
          answerText = ev.content || '';
        }
        else if(ev.type === 'error'){
          answerText = ev.message || '发生错误';
        }
        else if(ev.type === 'done'){
          const s = ev.stats || {};
          $('#sLlm').textContent = s.llm_calls ?? 0;
          $('#sTool').textContent = s.tool_calls ?? 0;
          $('#sTok').textContent = s.tokens ?? 0;
          if(s.elapsed != null){
            /* 契约：done.stats.elapsed 单位是“秒”（serving/bridge.py 用 round(...,1)） */
            const sec = Number(s.elapsed);
            $('#sTime').textContent = sec.toFixed(1) + 's';
          }
          markActive(null);
        }
      }
    }
  }catch(err){
    answerText = '请求失败：' + err.message + '\n请确认后端服务正在运行。';
  }

  const bubble = botEl.querySelector('.bubble');
  bubble.classList.remove('bubble');
  bubble.className = 'bubble' + (answerText.startsWith('请求失败') ? ' err' : '');
  const holder = document.createElement('span');
  bubble.innerHTML = '';
  bubble.appendChild(holder);

  if(answerText.startsWith('请求失败')){
    holder.textContent = answerText;
  }else{
    await typewrite(holder, answerText);
  }

  if(evidence.length){
    bubble.insertAdjacentHTML('beforeend',
      `<div class="evidence"><span class="lbl">证据评论</span>` +
      evidence.map(id => `<span class="chip-id">${esc(id)}</span>`).join('') + `</div>`);
  }
  botEl.querySelector('.meta').textContent = 'Supervisor Agent · 数据来自本地统计';
  scrollDown();

  $('#traceHint').textContent = '已完成';
  setBusy(false);
}

function setBusy(v){
  busy = v;
  $('#send').disabled = v;
  $('#q').disabled = v;
  if(!v) $('#q').focus();
}

/* ---------- 事件绑定 ---------- */
$('#composer').addEventListener('submit', e => {
  e.preventDefault();
  if(busy) return;
  const q = $('#q').value.trim();
  if(!q) return;
  $('#q').value = '';
  $('#q').style.height = 'auto';
  const w = document.querySelector('.welcome');
  if(w) w.remove();
  ask(q);
});

$('#q').addEventListener('keydown', e => {
  if((e.ctrlKey || e.metaKey) && e.key === 'Enter'){
    e.preventDefault();
    $('#composer').requestSubmit();
  }
});
$('#q').addEventListener('input', function(){
  this.style.height = 'auto';
  this.style.height = Math.min(this.scrollHeight, 110) + 'px';
});

$('#chips').innerHTML = SPECIMENS.map(s =>
  `<button type="button" class="chip">${esc(s)}</button>`).join('');
document.querySelectorAll('.chip').forEach(btn => {
  btn.addEventListener('click', () => {
    if(busy) return;
    $('#q').value = btn.textContent;
    $('#composer').requestSubmit();
  });
});

loadOverview();

/* 首屏就把服务状态显示出来，不必等到第一次提问 */
(async function probeHealth(){
  try{
    const h = await (await fetch('/api/health')).json();
    const b = $('#badge');
    if(h.live){
      b.classList.add('live');
      $('#badgeText').textContent = '真实模型 · ' + (h.model || 'live');
    }else{
      b.classList.remove('live');
      $('#badgeText').textContent = '演示模式 · 未配置 API key';
    }
  }catch(e){
    $('#badgeText').textContent = '后端未连接';
  }
})();

$('#q').focus();
