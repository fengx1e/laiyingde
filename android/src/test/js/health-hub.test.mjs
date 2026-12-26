import assert from 'node:assert/strict';
import test from 'node:test';
import '../../main/assets/health-hub.js';

test('health slots are opt-in, deduplicate reads and hide weight import after a manual entry', () => {
  const health = globalThis.LaiyingdeHealth;
  const requests = [];
  const send = (action, params) => requests.push({action, ...params});
  const node = {innerHTML: ''};
  globalThis.document = {getElementById: () => node};
  const model = {personal: {measurements: []}};
  assert.equal(health.slot(model, send), '');
  assert.equal(requests.length, 0);
  model.cloudSync = {enabled: true};
  health.slot(model, send);
  health.slot(model, send);
  assert.equal(requests.length, 1);
  const day = new Date(Date.now() + 28800000).toISOString().slice(0,10);
  health.receive(requests[0].requestId, {day, minutes:468, rhr:54, delta:-1, kg:74.4});
  assert.match(node.innerHTML, /7.8 h.*54 bpm.*低1.*healthWeight/);
  model.personal.measurements.push({day, weight:75});
  assert.doesNotMatch(health.slot(model, send), /healthWeight/);
  const rec = {session:'one', startedAt:100000, endedAt:200000, moves:[{sets:[[1,0,8,1],[2,0,8,0]]}],
    kept:[{sets:[[3,0,9,1]]}], marks:{1:{at:122000},2:{at:130000},3:{at:141000}}};
  assert.equal(health.slot(model,send,rec),'', 'Cloud sync alone must not opt people into workout HR');
  model.workoutHeart = {source:'site'};
  health.slot(model, send, rec);
  health.receive(requests[1].requestId, {samples:[[100,110],[150,140]]});
  assert.match(node.innerHTML, /平均 125 · 峰值 140 bpm/);
  assert.doesNotMatch(node.innerHTML,/data-hr-marker/);
  assert.equal(health.exerciseSlot(rec,1).match(/data-hr-marker/g).length,1);
  assert.equal(health.exerciseSlot(rec,0).match(/data-hr-marker/g).length,1);
  health.reset();
  node.innerHTML = '';
  health.receive(requests[1].requestId, {samples:[[100,140]]});
  assert.equal(node.innerHTML, '');
});

function renderChart(response, marks = {}, start = 100, end = 400) {
  const health = globalThis.LaiyingdeHealth;
  health.reset();
  let request;
  const node = {innerHTML:''};
  globalThis.document = {getElementById: () => node};
  const sets = Object.keys(marks).map(id => [+id, 500, 8, 1]);
  const rec = {session:'hr', startedAt:start*1000, endedAt:end*1000, moves:[{sets}], marks};
  health.slot({cloudSync:{enabled:true},workoutHeart:{source:'site'}}, (action, args) => { request = args; },rec);
  health.receive(request.requestId, response);
  return node.innerHTML;
}

test('full time axis excludes padding, keeps dense readings and breaks at gaps', () => {
  const html = renderChart({samples:[[99,199],[100,110],[105,120],[110,130],[390,140],[395,150],[400,160],[401,200]]},
    {1:{at:105000},2:{at:180000},3:{at:400500},4:{}},100,400.5);
  assert.match(html, /全程心率/);
  assert.match(html, /平均 135 · 峰值 160 bpm/);
  assert.match(html, /6 个采样点 · 间隔中位数 5 秒/);
  assert.match(html, /心率缺失 · 08:01:50–08:06:30/);
  assert.doesNotMatch(html,/data-hr-marker|第 1 组/);
  assert.match(html, /1 组缺少有效完成时间/);
  assert.equal(html.match(/<polyline/g).length, 2);
  assert.equal(html.match(/stroke-dasharray/g).length, 3);
  for (const bpm of [90,120,150]) assert.ok(html.includes('>' + bpm + '</text>'));
});

test('empty workouts and legacy sites stay invisible, sparse samples stay separate, and midnight is labelled', () => {
  assert.equal(renderChart({}), '');
  assert.equal(renderChart({samples:[]}), '');
  assert.equal(renderChart({samples:[[99,100],[401,120]]}), '');
  const html = renderChart({samples:[[57500,98],[57700,125]]}, {}, 57400, 57800);
  assert.doesNotMatch(html, /<polyline/);
  assert.equal(html.match(/class="hub-gap"/g).length, 3);
  assert.match(html, /23:56.*00:03/);
  assert.doesNotMatch(renderChart({samples:[[100,110],[160,123],[220,132],[280,116],[340,135],[400,125]]}), /心率缺失/);
});

test('same-phone hub requires opt-in, ignores stale replies and distinguishes interleaved exercises', () => {
  const health=globalThis.LaiyingdeHealth;
  health.reset();
  const nodes=new Map();
  globalThis.document = {getElementById(id) {
    if (!nodes.has(id)) nodes.set(id,{innerHTML:''});
    return nodes.get(id);
  }};
  const calls=[];
  const send=(cmd,args)=>calls.push({cmd,...args});
  const model={app:{localOnly:true},cloudSync:{enabled:false},workoutHeart:{source:'',local:true}};
  const rec={session:'local',startedAt:100000,endedAt:600000,moves:[
    {name:'推举',sets:[[1,0,8,1],[2,0,8,1],[3,0,8,1],[6,0,8,0]]}],
    kept:[{name:'计时',log:'time',sets:[[4,0,80,1],[5,0,30,1]]}],
    marks:{1:{at:160500},2:{at:250000},3:{at:590000},4:{at:430000},5:{at:900000},6:{at:550000}}};
  assert.equal(health.slot(model,send,rec),'');
  assert.equal(calls.length,0);
  model.workoutHeart.source='local';
  health.slot(model,send,rec);
  assert.equal(calls.length,1);
  const id=calls[0].requestId;
  health.receive(id,{sport:true,samples:[[100,89],[115,201],[116,148],[160,134],[161,197],[206,102],
    [249,123],[251,140],[350,136],[430,110],[589,122],[600,119]]});
  const overview=nodes.get('hub-'+id).innerHTML;
  const bench=health.exerciseSlot(rec,1);
  const timed=health.exerciseSlot(rec,0);
  assert.match(overview,/小米运动明细/);
  assert.doesNotMatch(overview,/data-hr-marker/);
  assert.equal(bench.match(/动作心率<\/b>/g).length,2);
  assert.match(bench,/第 1 组 · 08:02:40 完成 · 134 bpm/);
  assert.match(bench,/平均 141 · 峰值 148 · 休息约 60 秒 102 · 回落 46 bpm/);
  assert.match(bench,/第 2 组 · 08:04:10 完成 · 心率缺失/);
  assert.match(bench,/class="is-missing"/);
  assert.doesNotMatch(bench,/08:07:10 完成|08:09:10 完成/);
  assert.match(timed,/08:05:50 – 08:08:40/);
  assert.match(timed,/08:07:10 完成 · 110 bpm/);
  assert.equal(timed.match(/data-hr-marker/g).length,1);
  assert.match(timed,/1 组未记录完成时间/);
  model.workoutHeart.local=false;
  assert.equal(health.slot(model,send,rec),'');
  assert.equal(health.exerciseSlot(rec,1),'');
  health.receive(id,{sport:true,samples:[[101,217]]});
  assert.equal(nodes.get('hub-'+id).innerHTML,overview);
});

test('a single missing second breaks a sport curve and never gets a fabricated BPM', () => {
  const html=renderChart({sport:true,samples:[[100,90],[101,96],[103,141],[104,145]]},{1:{at:102000}},100,104);
  assert.equal(html.match(/<polyline/g).length,2);
  assert.equal(html.match(/class="hub-gap"/g).length,1);
  assert.match(html,/08:01:41–08:01:43/);
});

test('returning from the local hub refreshes empty history, preserving the original set number', () => {
  const health = globalThis.LaiyingdeHealth;
  health.reset();
  const calls = [];
  let node = null;
  globalThis.document = {getElementById: () => node};
  const model = {workoutHeart:{local:true,source:'local'}};
  const rec = {session:'return',startedAt:1765035600000,endedAt:1765038600000,
    moves:[{sets:[[7,500,8,0],[8,500,8,1],[9,500,8,1]]}],
    marks:{7:{at:1765035800000},8:{endedAt:1765036200},9:{completedAt:1765037400000}}};
  const send = (cmd,args) => calls.push(args.requestId);
  health.slot(model,send,rec);
  node = {innerHTML:''};
  health.receive(calls[0], {sport:true,samples:[]});
  assert.equal(node.innerHTML, '');
  health.refreshLocal();
  assert.deepEqual(calls,[calls[0],calls[0]]);
  health.receive(calls[1], {sport:true,samples:[[1765036200,122],[1765037400,128]]});
  const action = health.exerciseSlot(rec,0);
  assert.match(action,/第 2 组 · 23:50:00 完成 · 122 bpm/);
  assert.match(action,/第 3 组 · 00:10:00 完成 · 128 bpm/);
  assert.doesNotMatch(action,/第 1 组/);
  node = null;
  health.refreshLocal();
  assert.equal(calls.length,2);
  health.slot(model,send,rec);
  assert.notEqual(calls[2],calls[1]);
  node = {innerHTML:''};
  health.receive(calls[1],{sport:true,samples:[[1765036200,239]]});
  assert.equal(node.innerHTML, '');
  health.receive(calls[2],{sport:true,cached:true,samples:[[1765036200,124]]});
  assert.match(node.innerHTML,/上次同步/);
  health.reset();
  health.refreshLocal();
  assert.equal(calls.length,3);
});

test('old backups have only an overview and a concise explanation when readings exist', () => {
  assert.equal(renderChart({samples:[],sport:true},{1:{},2:{}}),'');
  const html=renderChart({samples:[[150,116],[151,120]],sport:true},{1:{},2:{rpe:8.5}});
  assert.match(html,/2 组缺少有效完成时间/);
  assert.doesNotMatch(html,/动作心率|完成 ·|data-hr-marker/);
});
