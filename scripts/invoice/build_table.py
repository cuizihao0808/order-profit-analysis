"""发票获取情况表：生成 xlsx（三店分表 + 说明）。

用法：python3 scripts/invoice/build_table.py reports/发票获取情况_2026-12-12.xlsx
      python3 scripts/invoice/to_html.py reports/发票获取情况_2026-12-12.xlsx reports/发票获取情况_2026-12-12.html

输入快照在 reports/invoice-data/：scope.json（正常/观望/新品清单）、proc_shop-*.json（MCP 拉的采购构成）、
offer_info.json（无下单记录的 1688 卖家）。供应商回复的开票信息写在本文件 KNOWN（按采购行）/ SELLER_KNOWN（按卖家）里。
"""
import json, re, collections, sys
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.worksheet.datavalidation import DataValidation
import os as _os
REPO=_os.path.abspath(_os.path.join(_os.path.dirname(__file__),'..','..'))+'/'
D=REPO+'reports/invoice-data/'

scope=json.load(open(D+'scope.json'))
full={}
for s in scope:
    for x in json.load(open(f'{REPO}src/data/products/{s}.json')): full[x['asin']]=x
REMAP={156:(995454001354,'B0GYF5796P 原货源东莞市伯曼过滤技术有限公司，已换佛山诚滤')}
EXCLUDE={351:'收纳盒和大全套包装盒',352:'头带包装 PP 盒',346:'两个装包装盒',347:'两个装包装盒'}
# 已知发票信息：procurementItemId -> dict
KNOWN={
 215:dict(t='普票+专票',p=0,z=10,c='普票不收点，可走 1688 平台下单；专票 +10 为旧记录',src='供应商回复 2026-12-12；专票取旧发票字段（B0HCZT8BMB）',raw='普票不收点，可以平台下单（旧记录：加2个点开普票要等，10个点专票）',note='平台下单'),
 218:dict(t='普票+专票',p=0,z=10,c='普票不收点，可走 1688 平台下单；专票 +10 为旧记录',src='供应商回复 2026-12-12；专票取旧发票字段（B0HCZT8BMB）',raw='普票不收点，可以平台下单（旧记录：加2个点开普票要等，10个点专票）',note='平台下单'),
 219:dict(t='普票+专票',p=0,z=10,c='普票不收点，可走 1688 平台下单；专票 +10 为旧记录',src='供应商回复 2026-12-12；专票取旧发票字段（B0HCZT8BMB）',raw='普票不收点，可以平台下单（旧记录：加2个点开普票要等，10个点专票）',note='平台下单'),
 25:dict(t='仅专票',z=12,c='无普票（非小规模）；专票走 1688 平台或对公都是 +12%',src='供应商回复 2026-12-12',raw='没有小规模的，没有普票，专票+12%，对公也是12个点，可以走平台',note='平台下单'),
 19:dict(t='仅专票',z=10,c='只能开专票（营业执照限制）；1688 平台下单或对公都只开专票',src='供应商回复 2026-12-12',raw='平台下单，我们这个营业执照只能开专票；对公只能开专票；10个点',note='换供应商；平台下单'),
 154:dict(t='普票+专票',p=3,z=13,c='普票：加 3 个点，开 1% 税率的普票',src='供应商回复 2026-12-12；专票取旧发票字段（B0GYFDQ2CG）',raw='3个点开一个点普票；旧记录：海绵，普票3个点开一个点票，专票13个点',note='B0GYFDQ2CG（黑白过滤套装）的海绵按旧记录也是这家，后台采购构成里没登记'),
 29:dict(t='普票',p=3,c='用企业 1688 账号下单',src='供应商回复 2026-12-12',raw='在企业1688下单，能开普票，开票需要补3个点',note='平台下单'),
 213:dict(t='普票',p=2,c='对公付款，普票 2 个点',src='用户提供 2026-12-12',raw='采购商是永龙纺织，开普票走对公两个点',note='对公付款；供应商：永龙纺织',seller='永龙纺织'),
 4:dict(t='普票',p=1,c='走 1688 平台下单',src='供应商回复 2026-12-12',raw='走平台，税点1，能开普票（旧记录：税点1）',note='平台下单'),
 13:dict(t='仅专票',z=10,c='走公户',src='旧发票字段（B0G2BL89SH）',raw='只能开专票 走公户+10个点'),
 2:dict(t='普票+专票',p=3,z=10,c='普票 1688 线上拍；专票线下对公付款',src='旧发票字段（B0G2BR58FK）',raw='用1688下单能开普票加3%；专票线下对公付款加10%'),
 155:dict(t='普票',p=4,c='对公付款开票',src='用户确认 2026-12-12（活性炭过滤片统一）',raw='对公付款开票，四个点'),
 228:dict(t='普票',p=4,c='对公付款开票',src='用户确认 2026-12-12（活性炭过滤片统一）',raw='对公付款开票，四个点'),
 231:dict(t='普票',p=1,c='1688 下单（要换店铺下单：沐森）',src='采购备注（插座垫片 233 行：全部改越海翼下单）',raw='走1688下单开普票，一个点，但是要换一个店（沐森）',note='平台下单'),
 232:dict(t='普票',p=1,c='1688 下单（要换店铺下单：沐森）',src='采购备注（插座垫片 233 行：全部改越海翼下单）',raw='同上',note='平台下单'),
 233:dict(t='普票',p=1,c='1688 下单（要换店铺下单：沐森）',src='采购备注',raw='走1688下单开普票，一个点，但是要换一个店（沐森）',note='平台下单'),
 229:dict(t='普票',p=1,c='走 1688 付款',src='采购备注',raw='走1688付款，能开普票，补1个点',note='平台下单'),
 230:dict(t='普票',p=1,c='走 1688 付款',src='采购备注',raw='走1688付款，能开普票，补1个点',note='平台下单'),
 251:dict(t='普票',p=1,c='不含税运',src='采购备注',raw='普票一个点，不含税运'),
 259:dict(t='普票',p=1,c='不含税运',src='采购备注',raw='普票一个点，不含税运'),
 335:dict(t='普票',p=1,c='',src='采购备注',raw='普票加一个点'),
 216:dict(t='普票',p=3,c='对公付款；0.125 元含税包邮，普票 3 个点',src='供应商回复 2026-12-12',raw='0.125含税包邮，普通发票3个点，对公付',note='对公付款'),
}
EXTRA={
 'B0FMY8F3ST':[dict(comp='蓝色鲨鱼（采购构成未登记货源）',oid=938605609842,seller='汕头市澄海区大探玩具店',t='普票',p=2,c='开票需补 2 个税点',src='用户提供 2026-12-12',raw='采购商是汕头市澄海区大探玩具店，开票需要补2个税点',note='回复没写票种，按普票记')],
}
SELLER_KNOWN={
 '深圳市馨奇美科技有限公司':dict(t='普票',p=13,c='需对公付款，加 13% 税点开票',src='供应商回复 2026-12-12（按卖家）',raw='加13%税点的，需要开票要对公付款',note='对公付款；回复没写票种，按普票记'),
 '永康市顺意塑料制品厂':dict(t='普票',p=2,c='100 元以下每票收 2 元，100 元以上加 2 个点',src='供应商回复 2026-12-12（按卖家）',raw='100元以下收2元一票，以上两个点',note='回复没写票种，按普票记'),
 '深圳市曼巴户外制品有限公司':dict(t='专票',c='在 1688 后台申请开专票（税点没说）',src='供应商回复 2026-12-12（按卖家）',raw='后台申请开专票',note='平台下单'),
 '台州椒江杰出电子商务商行(个体工商户)':dict(t='普票',p=1,c='普票加 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='普票一个点'),
 '台州椒江杰出电子商务商行':dict(t='普票',p=1,c='普票加 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='普票一个点'),
 '东莞市恒锦宇电子科技有限公司':dict(t='普票',p=1,c='普票加 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='普票+1'),
 '义乌市喜场日用品厂(个体工商户)':dict(t='普票',p=1,c='普票 1 个税点',src='供应商回复 2026-12-12（按卖家）',raw='开普票是一个税点'),
 '义乌市喜场日用品厂':dict(t='普票',p=1,c='普票 1 个税点',src='供应商回复 2026-12-12（按卖家）',raw='开普票是一个税点'),
 '东莞市铭旺箱包有限公司':dict(t='普票',p=0,c='开票不收税点',src='供应商回复 2026-12-12（按卖家）',raw='不收税点',note='回复没写票种，按普票记'),
 '广州骎锋塑料五金有限公司':dict(t='普票+专票',p=1,z=8,c='普票 1 个点，专票 8 个点；支持开一年内的订单',src='供应商回复 2026-12-12（按卖家）',raw='增值税普通发票1%，增值税专用发票8%，支持一年内的'),
 '深圳市宝德乐用品有限公司':dict(t='普票',p=1,c='只能开 1 个点的普票',src='供应商回复 2026-12-12（按卖家）',raw='只能开1个点的，开普票'),
 '深圳市坪山区量维创玩具厂(个体工商户)':dict(t='普票',p=0,c='普票不收点',src='供应商回复 2026-12-12（按卖家）',raw='普票不收点'),
 '广州市玮匠鑫商贸有限公司':dict(t='普票',p=2,c='加 2 个点',src='供应商回复 2026-12-12（按卖家）',raw='两个点',note='回复没写票种，按普票记'),
 '南宫市华畅毛毡有限公司':dict(t='普票',p=1,c='普票加 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='普票一个点'),
 '义乌市嫣伦家居用品有限公司':dict(t='普票',p=1,c='普票 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='1% 能开普票'),
 '广州晨美塑料制品有限公司':dict(t='普票',p=1,c='开票需对公付款，1 个点',src='供应商回复 2026-12-12（按卖家）',raw='开发票需要对公 1个点',note='对公付款；回复没写票种，按普票记'),
 '超印':dict(t='普票',p=1,c='平台下单能开普票，普票 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='平台下单能开普票，普票税点是1个点',note='平台下单'),
 '东莞市巨人包装制品有限公司':dict(t='普票',p=0,c='普票不收点',src='供应商回复 2026-12-12（按卖家）',raw='普票不收点'),
 '东莞市快又好包装材料有限公司':dict(t='普票',p=0,c='普票不收点',src='供应商回复 2026-12-12（按卖家）',raw='普票不收点'),
 '深圳市正方形纸制品有限公司':dict(t='普票',p=1,c='普票加 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='普票一个点'),
 '温州市中想制卡有限公司':dict(t='普票',p=1,c='普票加 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='普票收一个点'),
 '深圳市迈丰包装有限公司':dict(t='普票',p=0,c='普票不加点',src='供应商回复 2026-12-12（按卖家）',raw='可以开普通发票，不用加点'),
 '临海市镜鱼眼镜有限公司':dict(t='普票',p=1,c='加 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='一个点',note='回复没写票种，按普票记'),
 '东莞市横沥鼎盛劳保用品商行':dict(t='普票',p=0,c='开票不加点',src='供应商回复 2026-12-12（按卖家）',raw='不加点',note='回复没写票种，按普票记'),
 '东莞市桥头盛和胶粘制品厂':dict(t='普票',p=0,c='普票不加点',src='供应商回复 2026-12-12（按卖家）',raw='普票不加'),
 '义乌市兴韵电子商务商行':dict(t='普票',p=1,c='加 1 个点',src='供应商回复 2026-12-12（按卖家）',raw='一个点的',note='回复没写票种，按普票记'),
 '东莞市鑫坪包装材料有限公司':dict(t='普票',p=2,c='普票加 2 个点',src='供应商回复 2026-12-12（按卖家）',raw='普票，两个点'),
 '浙江乍浦塑料制品股份有限公司':dict(t='普票+专票',p=10,z=10,c='普票专票一样：加 10 个点，开 13% 税率的发票',src='供应商回复 2026-12-12（按卖家）',raw='普票和专票一样，加了10个点，开13个点的发票'),
 '深圳市飘舞体育用品有限公司':dict(t='普票',p=0,c='不加点，免费开普票',src='供应商回复 2026-12-12（按卖家）',raw='不加点，免费开普票'),
 '潮州市潮安区东凤镇顺永铛不锈钢制品厂(个体工商户)':dict(t='普票',p=0,c='开普票不收点，可走 1688 平台下单',src='供应商回复 2026-12-12（按卖家）',raw='普票不收点，可以平台下单',note='平台下单'),
 '深圳市百益来电子商务有限公司':dict(t='普票',p=0,c='对公转账，开普票不收点',src='供应商回复 2026-12-12（按卖家）',raw='对公转账，开普票，不收点')}
import os
OI=json.load(open(D+'offer_info.json')) if os.path.exists(D+'offer_info.json') else {}
# 采购需求汇总（2026-12-12 导出的 HTML 解析成 purchase_req_1212.json）：按 1688 offerId 套开票备注，同 ASIN 优先
REQ_SRC='采购需求汇总 2026-12-12'
REQ=collections.defaultdict(list)
if os.path.exists(D+'purchase_req_1212.json'):
    for r in json.load(open(D+'purchase_req_1212.json')):
        if r['oid'] and re.search('票|含税|免费开',r['note']): REQ[r['oid']].append(r)
CN={'一':1,'两':2,'二':2,'三':3,'四':4,'五':5}
def req_known(oid,asins):
    rs=REQ.get(oid) or []
    rs=[r for r in rs if set(r['asins'])&set(asins)] or rs
    notes=list(dict.fromkeys(r['note'] for r in rs))
    if not notes: return None
    n=notes[0]
    m=re.search(r'普票\D{0,2}?(\d+|[一两二三四五])\s*(?:个点|%)',n) or re.search(r'普票加\s*(\d+)\s*%',n)
    if m: p=int(m.group(1)) if m.group(1).isdigit() else CN[m.group(1)]; return dict(t='普票',p=p,c=f'普票加 {p} 个点',src=REQ_SRC,raw=n)
    if re.search('免费开|含票|含税',n): return dict(t='普票',p=0,c='开票不加点（'+('价格已含票' if '含' in n else '免费开')+'）',src=REQ_SRC,raw=n,note='原文没写票种，按普票记' if '普票' not in n else '')
    if '开普票' in n: return dict(t='普票',c=n,src=REQ_SRC,raw=n)
    return dict(t='待确认',c=n,src=REQ_SRC,raw=n,note='原文没写票种和税点')
CAT_ORDER={'正常':0,'观望':1,'新品':2}
def name_of(a):
    x=full.get(a,{}); return (x.get('name') or '').strip()
def disp(a,n): return f'{a}（{n}）' if n else a
def latest(specs):
    specs=[s for s in specs if s]
    return max(specs,key=lambda s:s.get('lastPurchasedAt') or '') if specs else None

HEAD=['店铺','父ASIN（中文品名）','分类','子ASIN','组件/规格备注','1688商品名','1688链接','offerId','卖家','最近单价(元)','同货源其他产品','开票类型','普票税点(%)','专票税点(%)','开票条件','发票信息来源','询问日期','备注']
wb=Workbook(); wb.remove(wb.active)
stats={}
URL={}
offer_users=collections.defaultdict(set)  # offerId -> {(store,parent)}
data={}
for s in ['shop-1','shop-2','shop-3']:
    p=json.load(open(D+f'proc_{s}.json')); data[s]=p
    meta={x['listingUuid']:x for x in scope[s]}
    for l in p['listings']:
        par=meta[l['listingUuid']]['parentAsin'] or l['asin']
        for it in l['procurementItems']:
            if it['parsedOfferId'] and it['procurementItemId'] not in EXCLUDE:
                offer_users[it['parsedOfferId']].add((l['storeCode'],par))
for s in ['shop-1','shop-2','shop-3']:
    p=data[s]; meta={x['listingUuid']:x for x in scope[s]}
    store=p['listings'][0]['storeCode']
    parents=collections.OrderedDict()
    for l in p['listings']:
        m=meta[l['listingUuid']]; par=m['parentAsin'] or l['asin']
        g=parents.setdefault(par,{'children':[],'cats':set(),'items':collections.OrderedDict(),'empty':[]})
        g['children'].append(l['asin']); g['cats'].add(m['category'])
        if l['asin']==par or 'uuid' not in g: g['uuid']=l['listingUuid']
        URL[par]=g['uuid']
        if not l['procurementItems']: g['empty'].append(l['asin'])
        for it in l['procurementItems']:
            if it['procurementItemId'] in EXCLUDE and par!='B0GYF9RK5Y': continue
            rm=REMAP.get(it['procurementItemId'])
            if rm: it=dict(it,parsedOfferId=rm[0],purchaseLink=f'https://detail.1688.com/offer/{rm[0]}.html',notes='')
            key=it['parsedOfferId'] or ('note:'+(it['notes'] or '').strip())
            e=g['items'].setdefault(key,{'it':it,'children':[],'notes':[],'ids':[],'extra':[]})
            if rm: e['extra'].append(rm[1])
            e['children'].append(l['asin']); e['ids'].append(it['procurementItemId'])
            n=(it['notes'] or '').strip()
            if n and n not in e['notes']: e['notes'].append(n)
    def pname(par,g):
        n=name_of(par) if par in g['children'] else ''
        if not n:
            ns=[name_of(c) for c in g['children'] if name_of(c)]
            n=min(ns,key=len) if ns else ''
        return n
    rows=[]
    for par,g in parents.items():
        cat='/'.join(sorted(g['cats'],key=lambda c:CAT_ORDER[c]))
        pn=pname(par,g); pd=disp(par,pn)
        base=[store,pd,cat]
        allch=sorted(set(g['children']))
        for key,e in g['items'].items():
            it=e['it']; oid=it['parsedOfferId']
            sp=latest(p['offers'].get(str(oid)) or []) if oid else None
            ch=sorted(set(e['children']))
            chs='全部变体' if len(allch)>1 and ch==allch else '、'.join(disp(c,name_of(c)) for c in ch) if len(allch)>1 else ''
            others=sorted(u for u in offer_users.get(oid,set()) if u!=(store,par)) if oid else []
            oth='；'.join(f'{st} {disp(a,name_of(a) or "")}' for st,a in others)
            k=next((KNOWN[i] for i in e['ids'] if i in KNOWN),None)
            if not k and oid and e['ids'][0] not in EXCLUDE: k=req_known(oid,ch)
            remark=list(e['extra'])
            if not oid: remark.append('链接不是 1688 商品链接或残缺：'+(it['purchaseLink'] or '空'))
            if not oid and '超印' in ' '.join(e['notes']): sp={'productName':'','sellerName':'超印','lastPriceFen':None}
            elif not sp:
                oi=OI.get(str(oid)) or {}
                if oi.get('sellerName') and not oi.get('error'):
                    sp={'productName':oi.get('title') or '','sellerName':oi['sellerName'],'lastPriceFen':None}
                    remark.append('无下单记录，卖家取自 1688 商品页，单价待补')
                else: remark.append('无 1688 下单记录，卖家/单价待补')
            if g['empty']: pass
            sk=SELLER_KNOWN.get((sp or {}).get('sellerName'))
            if k and sk and k.get('src')==REQ_SRC:
                if (k['t'],k.get('p'))!=(sk['t'],sk.get('p')): remark.append(f'{REQ_SRC}写的是「{k["raw"]}」，与供应商回复不同，以供应商回复为准')
                k=sk
            if not k and sp: k=sk
            if k and k.get('seller'): remark=[r for r in remark if '卖家/单价待补' not in r and '卖家取自' not in r]
            if k and k.get('seller'): sp=dict(sp or {},sellerName=k['seller'],productName=(sp or {}).get('productName',''),lastPriceFen=(sp or {}).get('lastPriceFen'))
            if k and k.get('note'): remark.insert(0,k['note'])
            if k and k.get('raw'): remark.append('原文：'+k['raw'])
            row=base+[chs,' / '.join(e['notes']).replace('\n',' / '),
                (sp or {}).get('productName') or '', it['purchaseLink'] or '', str(oid) if oid else '',
                (sp or {}).get('sellerName') or '', round(sp['lastPriceFen']/100,2) if sp and sp.get('lastPriceFen') is not None else None,
                oth, k['t'] if k else '未问', (k or {}).get('p'), (k or {}).get('z'), (k or {}).get('c',''), (k or {}).get('src',''), '', '；'.join(remark)]
            rows.append((CAT_ORDER[min(g['cats'],key=lambda c:CAT_ORDER[c])],par,row))
        for x in EXTRA.get(par,[]):
            oid=x.get('oid')
            rows.append((CAT_ORDER[min(g['cats'],key=lambda c:CAT_ORDER[c])],par,base+[disp(x['child'],name_of(x['child'])) if x.get('child') else '',x['comp'],x.get('pname',''),
                f'https://detail.1688.com/offer/{oid}.html' if oid else '',str(oid) if oid else '',x.get('seller',''),None,'',x['t'],x.get('p'),x.get('z'),
                x.get('c',''),x['src'],'','；'.join(([x['note']] if x.get('note') else [])+['原文：'+x['raw'],'后台采购构成里没登记这个货源'])]))
        if not g['items'] and not EXTRA.get(par):
            rows.append((CAT_ORDER[min(g['cats'],key=lambda c:CAT_ORDER[c])],par,base+['','（系统未登记采购构成）','','','','',None,'','未问',None,None,'','','','需先在系统补登采购货源']))
        elif g['empty']:
            for r in rows:
                if r[1]==par: r[2][17]=(r[2][17]+'；' if r[2][17] else '')+'未登记采购构成的变体：'+'、'.join(g['empty'])
    rows.sort(key=lambda r:(r[0],r[1]))
    ws=wb.create_sheet(store)
    ws.append(HEAD)
    for _,_,r in rows: ws.append(r)
    hf=Font(name='Arial',bold=True,color='FFFFFF'); fill=PatternFill('solid',fgColor='305496')
    inp=PatternFill('solid',fgColor='FFF2CC')
    for c in ws[1]: c.font=hf; c.fill=fill; c.alignment=Alignment(vertical='center',wrap_text=True)
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.font=Font(name='Arial'); c.alignment=Alignment(vertical='top',wrap_text=True)
        for i in range(11,17): row[i].fill=inp
        row[9].number_format='0.00'
        par=row[1].value.split('（')[0]
        if URL.get(par):
            row[1].hyperlink=f'https://web.shuidongtech.com/main/amazon/listing/{URL[par]}?tab=specs'
            row[1].font=Font(name='Arial',color='0563C1',underline='single')
    widths=[6,30,8,22,40,30,30,15,26,10,30,12,10,10,24,26,12,36]
    for i,w in enumerate(widths): ws.column_dimensions[chr(65+i)].width=w
    ws.freeze_panes='C2'; ws.auto_filter.ref=ws.dimensions
    n=ws.max_row
    dv=DataValidation(type='list',formula1='"普票,专票,普票+专票,仅专票,不能开,待确认,未问"',allow_blank=True); ws.add_data_validation(dv); dv.add(f'L2:L{n}')
    dv2=DataValidation(type='decimal',operator='between',formula1='0',formula2='20',allow_blank=True); ws.add_data_validation(dv2); dv2.add(f'M2:N{n}')
    dv3=DataValidation(type='date',operator='greaterThan',formula1='45000',allow_blank=True); ws.add_data_validation(dv3); dv3.add(f'Q2:Q{n}')
    for r in range(2,n+1): ws.cell(r,17).number_format='yyyy-mm-dd'
    cnt=collections.Counter(r[2][11] for r in rows)
    stats[store]=dict(parents=len(parents),rows=len(rows),known=sum(v for k,v in cnt.items() if k!='未问'),types=dict(cnt),nooffer=sum(1 for r in rows if '链接不是' in r[2][17]),nohist=sum(1 for r in rows if '无 1688 下单记录' in r[2][17]),noproc=sum(1 for r in rows if '未登记采购构成）' in r[2][4]))
ws=wb.create_sheet('说明')
for line in [
 ['发票获取情况表 · 生成于 2026-12-12'],
 ['范围','三店分类为 正常/观望/新品 的产品；变体按父体合并，同一父体下同一 1688 商品只列一行（「子ASIN」列写明用在哪些变体）'],
 ['已排除','纯包装：CZH 织物收纳盒套装的包装盒与头带 PP 盒、不锈钢饭盒的两个装包装盒（采购行 346/347/351/352）。B0GYF9RK5Y 卡牌运输套装的飞机盒/手套袋/珍珠棉属于套装组成，保留'],
 ['要填的列','黄色列：开票类型（下拉）、普票税点(%)、专票税点(%)、开票条件、发票信息来源、询问日期、备注'],
 ['税点填法','填数字，3 表示加 3 个点；不能开票的留空'],
 ['已预填','旧「发票情况」字段 6 条已拆到对应组件；采购备注里写明的开票条件也已预填，来源列注明出处'],
 ['采购需求汇总','CZH 新品按「采购需求汇总 2026-12-12」的备注预填（按 1688 商品对应）；「免费开 / 含票 / 含税」按普票 0 个点记，原话在备注列'],
 ['父ASIN 链接','点父ASIN（中文品名）直接打开后台该产品的采购规格页（与项目里「去下单」相同）；变体父体链到父体本身，父体不在范围内时链到第一个子体'],
 ['同货源其他产品','同一个 1688 商品还用在哪些产品上，问一次可以同步填'],
 ['导入飞书','每个店铺一张表，表头单行、没有合并单元格，可直接导入多维表格；本说明页不用导入'],
]: ws.append(line)
ws.column_dimensions['A'].width=16; ws.column_dimensions['B'].width=110
for row in ws.iter_rows():
    for c in row: c.font=Font(name='Arial',bold=(c.column==1)); c.alignment=Alignment(wrap_text=True,vertical='top')
out=sys.argv[1]; wb.save(out)
print(json.dumps(stats,ensure_ascii=False,indent=1))
