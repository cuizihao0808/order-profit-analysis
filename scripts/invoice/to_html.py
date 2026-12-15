import openpyxl, html, sys, re
src, out = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src)
E = lambda v: html.escape('' if v is None else str(v))
stores = wb.sheetnames[:3]
tabs, panels = [], []
for i, n in enumerate(stores):
    ws = wb[n]
    head = [c.value for c in ws[1]]
    rows = list(ws.iter_rows(min_row=2))
    filled = sum(1 for r in rows if r[11].value not in ('未问', None))
    tabs.append(f'<button class="tab{" on" if i==0 else ""}" data-t="{n}">{n}<span>{len(rows)} 行 · 已有 {filled}</span></button>')
    W=[3,11,3.5,9,16,11,6,0,11,0,0,6,4,4,10,0,0,12]
    SHOW=[j for j,w in enumerate(W) if w]
    tot=sum(W)
    cg='<colgroup>'+''.join(f'<col style="width:{W[j]/tot*100:.2f}%">' for j in SHOW)+'</colgroup>'
    th = ''.join(f'<th class="c{j}">{E(h)}</th>' for j, h in enumerate(head) if j in SHOW)
    trs = []
    prev = None
    for r in rows:
        v = [c.value for c in r]
        cells = []
        for j, c in enumerate(r):
            if j not in SHOW: continue
            val = c.value
            if j == 1 and c.hyperlink:
                txt = f'<a href="{E(c.hyperlink.target)}" target="_blank" rel="noopener noreferrer">{E(val)}</a>'
            elif j == 6 and val:
                m = re.search(r'offer/(\d+)', str(val))
                label = '打开 1688' if m else str(val)[:40]
                txt = f'<a href="{E(val)}" target="_blank" rel="noopener noreferrer" title="{E(val)}">{label if m else E(label)}</a>'
            elif j == 9 and val is not None:
                txt = f'{val:.2f}'
            elif j in (12, 13) and val is not None:
                txt = f'{val:g}'
            else:
                txt = E(val)
            cls = f'c{j}'
            if j == 11: cls += ' ask' if val == '未问' else ' got'
            tip = f' title="{E(val)}"' if j in (4,5,10,14,15,17) and val else ''
            cells.append(f'<td class="{cls}"{tip}><div class="cl">{txt}</div></td>')
        grp = ' class="first"' if v[1] != prev else ''
        prev = v[1]
        trs.append(f'<tr{grp}>' + ''.join(cells) + '</tr>')
    panels.append(f'<section class="panel{" on" if i==0 else ""}" id="p-{n}"><div class="wrap"><table>{cg}<thead><tr>{th}</tr></thead><tbody>{"".join(trs)}</tbody></table></div></section>')
notes = ''.join(f'<tr><th>{E(r[0])}</th><td>{E(r[1] if len(r)>1 else "")}</td></tr>' for r in wb['说明'].iter_rows(values_only=True) if r[0])
doc = f'''<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><base target="_blank"><title>发票获取情况 · 2026-12-12</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{{--bg:#f7f7f5;--fg:#1f2328;--mut:#6b7280;--line:#e5e7eb;--acc:#2563eb;--ask:#fff7e0;--got:#e7f6ec}}
*{{box-sizing:border-box}}body{{margin:0;font:13px/1.5 -apple-system,"PingFang SC","Helvetica Neue",Arial,sans-serif;background:var(--bg);color:var(--fg)}}
header{{padding:16px 20px 8px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}}h1{{font-size:18px;margin:0}}
.tabs{{display:flex;gap:6px}}.tab{{border:1px solid var(--line);background:#fff;border-radius:8px;padding:6px 12px;cursor:pointer;font-weight:600}}
.tab span{{font-weight:400;color:var(--mut);margin-left:6px;font-size:12px}}.tab.on{{border-color:var(--acc);color:var(--acc)}}
input{{padding:6px 10px;border:1px solid var(--line);border-radius:8px;min-width:240px}}
.panel{{display:none;padding:0 12px 20px}}.panel.on{{display:block}}
.wrap{{border:1px solid var(--line);border-radius:8px;background:#fff}}
table{{border-collapse:collapse;table-layout:fixed;width:100%}}.cl{{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all}}th,td{{padding:5px 6px;font-size:12px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}}
thead th{{position:sticky;top:0;background:#f1f3f5;z-index:2;font-size:12px;word-break:break-all}}


tr.first td{{border-top:2px solid #d0d7de}}td.c5,td.c10,td.c17{{color:var(--mut)}}
td.ask{{background:var(--ask)}}td.got{{background:var(--got);font-weight:600}}
a{{color:var(--acc);text-decoration:none}}td.c6 a{{white-space:nowrap}}a:hover{{text-decoration:underline}}
.notes{{padding:0 20px 24px}}.notes table{{width:auto;table-layout:auto;background:#fff;border:1px solid var(--line);border-radius:8px}}.notes th{{white-space:nowrap;width:120px}}
details summary{{cursor:pointer;color:var(--mut);padding:8px 0}}
</style></head><body>
<header><h1>发票获取情况</h1><div class="tabs">{"".join(tabs)}</div><input id="q" placeholder="搜 ASIN / 品名 / 卖家 / 组件"></header>
{"".join(panels)}
<div class="notes"><details><summary>说明</summary><table>{notes}</table></details></div>
<script>
const KEY='invoice-table-store';
function show(t){{const b=document.querySelector('.tab[data-t="'+t+'"]');if(!b)return;document.querySelectorAll('.tab,.panel').forEach(x=>x.classList.remove('on'));b.classList.add('on');document.getElementById('p-'+t).classList.add('on');try{{localStorage.setItem(KEY,t)}}catch(e){{}}try{{history.replaceState(null,'','#'+t)}}catch(e){{location.hash=t}}}}
document.querySelectorAll('.tab').forEach(b=>b.onclick=()=>{{savePos();show(b.dataset.t);const y=loadPos()[b.dataset.t];scrollTo(0,y||0)}});
let saved=location.hash.slice(1);if(!saved){{try{{saved=localStorage.getItem(KEY)}}catch(e){{}}}}if(saved)show(saved);
const SKEY='invoice-table-scroll';
function cur(){{return (document.querySelector('.tab.on')||{{}}).dataset?.t||'CZH'}}
function loadPos(){{try{{return JSON.parse(localStorage.getItem(SKEY)||'{{}}')}}catch(e){{return {{}}}}}}
function savePos(){{try{{const m=loadPos();m[cur()]=scrollY;localStorage.setItem(SKEY,JSON.stringify(m))}}catch(e){{}}}}
if('scrollRestoration' in history)history.scrollRestoration='manual';
let tmr;addEventListener('scroll',()=>{{clearTimeout(tmr);tmr=setTimeout(savePos,150)}},{{passive:true}});
addEventListener('pagehide',savePos);addEventListener('beforeunload',savePos);
function restore(){{const y=loadPos()[cur()];if(y)scrollTo(0,y)}}
restore();addEventListener('load',restore);
document.getElementById('q').oninput=e=>{{const q=e.target.value.trim().toLowerCase();document.querySelectorAll('tbody tr').forEach(tr=>tr.style.display=!q||tr.textContent.toLowerCase().includes(q)?'':'none')}};
</script></body></html>'''
open(out, 'w').write(doc)
print('ok')
