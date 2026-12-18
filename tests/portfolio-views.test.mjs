import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const html = read('portfolio/index.html');
const work = JSON.parse(html.match(/const WORK = (\[.*?\]);/)[1]);
const items = work.map(d => ({ d, ar: d.w/d.h }));
const js = read('design/work.js');
function loadView(search) {
  const code = js.slice(js.indexOf('const byFrame'),js.indexOf("$$('[data-count]"));
  const layout = js.slice(js.indexOf('function bookLayout'),js.indexOf('function clearPencil'));
  return runInNewContext(js.match(/const PLATES = .*;/)[0] + code + layout + '({filter, sets, bookLayout, sheetLayout})',
    {items, location:{ search }, URLSearchParams, innerHeight:800, clamp:(a,b,c)=>Math.min(c,Math.max(a,b))});
}
test('portfolio selections open by URL and preserve all original frames', () => {
  const {sets,filter} = loadView('');
  assert.equal(filter,'highlights');
  assert.equal(loadView('?view=constructor').filter,'highlights');
  assert.equal(loadView('?utm_source=ig&view=indoors').filter,'indoors');
  assert.equal(sets.get('all').length,64);
  for(const [key, list] of sets) {
    assert.equal(new Set(list.map(i=>i.d.n)).size,list.length);
    assert.ok(html.includes('data-count="'+key+'">'+list.length+'</sup>'),key);
    for (const {d} of list) assert.ok(existsSync(new URL('.'+d.full,root)),d.full);
  }
  assert.ok(sets.get('indoors').every(i=>i.d.cat==='wedding'));
});
test('all six selections fit mobile and desktop in both layouts', () => {
  const {sets,bookLayout,sheetLayout} = loadView('');
  for(const [key,list] of sets) for(const w of [280,350,722,1350]) for(const layout of [bookLayout,sheetLayout]) {
    const {rects,height} = layout(list,w);
    assert.equal(rects.size,list.length);
    for(const r of rects.values()) {
      assert.ok(r.w>0 && r.h>0 && r.x>=0 && r.x+r.w<=w+.01 && r.y+r.h<=height+.01,key+' at '+w);
    }
    if (['highlights','indoors'].includes(key)) assert.equal([...rects.keys()].at(-1).d.n,'52');
  }
});
test('the indoor selection is reachable from the guide, homepage and multi-wedding story',()=>{
  for(const file of ['guide/index.html','index.html','stories/index.html']) assert.ok(read(file).includes('href="/portfolio/?view=indoors"'),file);
  assert.ok(read('stories/index.html').includes('From several weddings'));
});
