import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file,root),'utf8');
const js = read('guide/guide.js');
const home = read('index.html');
const links = read('links/index.html');

test('mobile links show full galleries and short weddings without full-size backgrounds', () => {
  assert.ok(links.indexOf('/?gallery=1#letter') > 0);
  for (const page of [links,home,read('guide/index.html')]) assert.ok(page.includes('/events/#micro-weddings'));
  assert.doesNotMatch(links, /hero-image-\d|styles\.css/);
  const photos = [...links.matchAll(/<img src="\/([^"]+)"/g)];
  assert.equal(photos.length,7);
  assert.ok(photos.reduce((sum,m)=>sum+statSync(new URL(m[1],root)).size,0)<180000);
  assert.match(home, /<option value="unsure" selected>/);
  assert.match(home, /data-h="7">Seven hours<span class="rate">\$4,000/);
});

test('guide shares only a valid selected quarter-hour window and package options', () => {
  const time = js.slice(js.indexOf('const START ='),js.indexOf('function fmt(m)'));
  const query = js.match(/const query = .*;/)[0];
  for (const [h, input, expected] of [[6,'900','900'],[10,'840','840'],[10,'850',null],[10,'855',null],[6,'-15',null],[7,'foo',null],[7,'',null]]) {
    const q = new URLSearchParams({ start:input, notes:'private', utm_source:'ig' });
    const result = runInNewContext(time + query + ' query(true)', {q,state:{hours:h},DAY0:660, DAY1:1440,forCode:'',hasSecond:()=>false,channel:'Instagram'});
    const out = new URLSearchParams(result);
    assert.equal(out.get('start'),expected);
    assert.equal(out.get('h'),String(h));
    assert.equal(out.has('utm_source')||result.includes('private'),false);
  }
});
test('indoor gallery request keeps the selected hours and personal notes', () => {
  const functions = js.slice(js.indexOf('function inquiryNotes()'),js.indexOf('\n  }',js.indexOf('function message()'))+4);
  const vals = { '#galleryRequest':{checked:true}, '#notes':{value:'Church and dinner'} };
  const message = runInNewContext(functions+' message()', {
    $:sel=>vals[sel], moved:true, start:840, state:{hours:10}, items:()=>[],total:()=>8000,money:n=>'$'+n,fmtRange:(a,b)=>a+'-'+b
  });
  assert.match(message,/840-1440/);
  assert.match(message,/indoor ceremony and reception/);
  assert.match(message,/Church and dinner/);
  assert.match(js,/notes: inquiryNotes\(\), window:/);
});

test('public and personal guide initialization resolves referral before updating courthouse links', () => {
  const html = read('guide/index.html');
  const textContent = html.split('id="guide-prices">')[1].split('</script>')[0];
  const init = js.slice(0,js.indexOf('/* ---------- Handwriting')) + 'return {state, channel, total: total()}; })()';
  for (const [search, amount] of [['',4500],['?h=6&start=900&utm_source=ig',3500],['?h=7&p=1',4000],['?c=heirloom&p=1',8000],['?for=abcdefghijklmnopqrstuvwx',4500]]) {
    const nodes = { '#guide-prices':{textContent}, '#shortCover':{}, '#shortWeddings':{}, '#shortWeddings a':{} };
    const config = runInNewContext(init, { location:{search}, window:{}, matchMedia:()=>({matches:false}), URLSearchParams, document:{querySelector:s=>nodes[s]} });
    assert.equal(config.total,amount);
    if(search.includes('utm_source=ig')) {
      assert.equal(config.channel,'Instagram');
      assert.equal(nodes['#shortCover'].href,'/events/?utm_source=ig#micro-weddings');
    }
    if(search.includes('?for=')) assert.equal(nodes['#shortCover'].hidden,true);
  }
});
