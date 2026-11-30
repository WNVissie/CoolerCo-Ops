import html, json
E=html.escape
ACT={'cust':('Customer','#c2410c'),'reg':('Region / rep','#7c3aed'),'sup':('Supervisor / office','#1240e0'),
     'wh':('Warehouse','#0f766e'),'drv':('Driver','#a16207'),'tech':('Technician','#a16207'),'sys':('CoolerCo (automatic)','#475569')}
# step: (actor, title, sub, [branches]) ; branch: (condition, [(kind, actor, title, sub)])  kind: bad|ok|nt
FLOWS=[
('deliver','Delivery','A new cooler goes to a store. Customer requests need approval; staff-logged cases are Open straight away. SLA class C = 24 working hours from logging.',[
 ('cust','Logs a new cooler','Portal ➕ New asset, or office ➕ New case',[]),
 ('reg','Approves the request','Region portal ✅ To approve → Open',[('Rejected',[('bad','sys','Case Rejected','reason kept, customer sees it')])]),
 ('sup','Routes the case','🧪 Test routes / RouteIQ → In Service',[]),
 ('wh','Picks a ready cooler','Same model first → cooler Picked',[
    ('In repair bay / picked',[('bad','wh','Refused','pick another cooler')]),
    ('No cooler in stock',[('bad','wh','🚫 Out of stock','Action Required, nothing loaded')]),
    ('No barcode yet',[('nt','wh','🏷 Print barcode first','P-touch, then scan it')])]),
 ('drv','Sees route + cooler','Field app → My trip, 🏭 Start trip',[('Left late',[('nt','drv','⏱ Delay + reason','supervisor sees it')]),
    ('Client cancels, cooler on truck',[('bad','sys','Cancelled on route','cooler on 📥 Expected back'),('ok','wh','Scanned at receiving','back to RTW')])]),
 ('drv','Arrives at the store','📍 Arrived with GPS',[('More than 300 m away',[('nt','drv','Distance warning','reason chips, never blocks')])]),
 ('drv','Job card','scan cooler, 2 photos, signature → Completed',[
    ('Closed · not found · no contact · refused',[('bad','sys','Action Required','case on 🧭 desk'),('bad','wh','Cooler on 📥 Expected back','until the same cooler is scanned'),('ok','wh','Scanned at receiving','back to RTW, then reschedule or cancel')]),
    ('Wrong cooler scanned back',[('bad','wh','⛔ Wrong cooler','scan the right one')]),
    ('Ran out of time',[('nt','sys','Stays open','next visit')])]),
 ('drv','Leaves the store','🚪 Left with GPS',[]),
 ('sys','Case Solved','cooler At outlet · pick released · portals + supervisor see Solved',[]),
]),
('removal','Removal','A cooler is collected from a store and goes to the workshop. SLA class D = 48 working hours.',[
 ('cust','Asks for a collection','Portal 📦 Collection, or office ➕ New case',[('Cooler has an open case',[('bad','sys','Blocked','💬 Ask about this case instead')])]),
 ('reg','Approves the request','Region portal → Open',[('Rejected',[('bad','sys','Case Rejected','')])]),
 ('sup','Routes the case','test route / RouteIQ → In Service',[]),
 ('drv','Goes to the store','🏭 Start trip · 📍 Arrived (GPS)',[]),
 ('drv','Job card','scan the cooler as removed → Completed',[
    ('Closed · not found · no contact · refused',[('bad','sys','Action Required','cooler stays at the store'),('nt','sup','Reschedule or cancel','new case is linked')]),
    ('Cooler not there',[('bad','sys','Action Required','asset missing'),('nt','sup','Office decides','')])]),
 ('sys','Removal Solved','Repair at Workshop logged + linked · cooler 🚚 on the truck, 📥 Expected back',[]),
 ('wh','Scanned at receiving','Bay board 📥 Receive → 🟠 repair bay',[
    ('Register says at a store',[('nt','wh','⚠ Receive anyway?','goes in as to audit')]),
    ('Not scanned in 8 working h',[('bad','wh','Overdue','red on Expected back')])]),
 ('sys','Continues as Repair at Workshop','cooler not available until repaired',[]),
]),
('replacement','Replacement','A new cooler goes in and the old one comes back. Logged from the office for now (not yet on the customer portal). SLA class C.',[
 ('sup','Logs the replacement','➕ New case: store, old cooler, model wanted → Open',[('Cooler has an open case',[('bad','sys','Refused','one open case per cooler')])]),
 ('sup','Routes the case','test route / RouteIQ → In Service',[]),
 ('wh','Picks the new cooler','same model first → Picked',[('No cooler in stock',[('bad','wh','🚫 Out of stock','Action Required')]),('No barcode yet',[('nt','wh','🏷 Print barcode first','')])]),
 ('drv','Goes to the store','🏭 Start trip · 📍 Arrived (GPS)',[]),
 ('drv','Job card','scan new (delivered) + old (removed) → Completed',[
    ('Refused · closed · not found · no contact',[('bad','sys','Action Required','old cooler stays at the store'),('bad','wh','New cooler 📥 Expected back','the one that would have been delivered'),('ok','wh','Scanned at receiving','back to RTW, then reschedule or cancel')]),
    ('New delivered, old not collected',[('nt','sys','Solved (partial)','new cooler At outlet'),('nt','sys','Follow-up Removal','for the old cooler')]),
    ('Old collected, new not delivered',[('nt','sys','Solved (partial)','old cooler to the workshop'),('nt','sys','Repair at Workshop + follow-up Delivery','')])]),
 ('sys','Replacement Solved','new cooler At outlet · old 🚚 on the truck · Repair at Workshop logged',[]),
 ('wh','Old cooler scanned in','📥 Receive → 🟠 repair bay',[('Wrong cooler scanned',[('bad','wh','⛔ Wrong cooler','')])]),
 ('sys','Continues as Repair at Workshop','',[]),
]),
('workshop','Repair at Workshop','The cooler is in the warehouse. Logged automatically after a Removal or Replacement (or from the office). SLA class D.',[
 ('sys','Repair case logged','linked to the Removal / Replacement',[]),
 ('wh','Cooler in the repair bay','scanned in at receiving · 🟠 repair',[('Someone tries to pick it',[('bad','wh','⛔ Not available','until the repair is closed')])]),
 ('wh','Workshop repairs it','Magnum: repairs go to COM in the Workshop upload',[]),
 ('sup','Closes the case','✅ Close case → Service Complete',[
    ('Repair failed',[('bad','sys','Action Required','no cancel for workshop repairs'),('nt','sup','Relog repair or 🗑 Scrap','Scrap case, cooler to be scrapped')]),
    ('Lack of material',[('bad','sys','Action Required','wait for parts'),('nt','sup','Relog repair','')]),
    ('Needs branding / decal',[('nt','sys','Decal @WH case','cooler to be branded (🟡)')])]),
 ('sys','Ready to work','Solved · cooler 🟢 RTW · free to pick',[]),
]),
('pos','Repair at the store','A technician repairs the cooler at the store. No approval needed. Priority comes from what the customer reports.',[
 ('cust','Logs a repair','Portal 🔧 Repair: what is wrong + what is happening to the product',[('Cooler has an open case',[('bad','sys','Blocked','💬 Ask about this case')]),('Repaired in last 30 days',[('nt','sys','🔁 Repeat repair','linked to the earlier case')])]),
 ('sys','Open straight away','Product spoilt → High, class A 8 h + alarm · normal → B 16 h · light / cosmetic → E 72 h',[]),
 ('sup','Routes to a technician','test route / RouteIQ → In Service',[]),
 ('tech','Goes to the store','My trip · 🏭 Start trip · 📍 Arrived (GPS)',[]),
 ('tech','Job card','repair work + spares, photos, signature → Completed',[
    ('Repair failed',[('bad','sys','Action Required','cooler stays at the store'),('nt','sup','New repair, Replacement or Removal','or cancel')]),
    ('Lack of material',[('bad','sys','Action Required',''),('nt','sup','New repair visit','')]),
    ('Closed · not found · no contact · refused',[('bad','sys','Action Required',''),('nt','sup','Reschedule or cancel','')]),
    ('Phone down / no signal',[('nt','sup','Office ✅ Close case','reason required')])]),
 ('tech','Leaves the store','🚪 Left with GPS',[]),
 ('sys','Case Solved','cooler stays At outlet · counted as seen at its store · customer sees Solved',[]),
]),
]
MW,BW,H,RG=270,205,64,20
MX,LX,BX,BG=20,290,430,30
ROW=H+RG
def wrap(t,n):
    out,l=[], ''
    for w in t.split():
        if len(l)+len(w)+1>n and l: out.append(l); l=w
        else: l=(l+' '+w).strip()
    if l: out.append(l)
    return out
def box(x,y,w,kind,actor,title,sub):
    name,col=ACT[actor]; s=[]
    cls={'bad':'bx bad','ok':'bx ok','nt':'bx nt','main':'bx'}[kind]
    s.append(f'<rect class="{cls}" x="{x}" y="{y}" width="{w}" height="{H}" rx="7"/>')
    s.append(f'<rect x="{x}" y="{y}" width="6" height="{H}" rx="3" fill="{col}"/>')
    s.append(f'<text class="ac" x="{x+14}" y="{y+15}" fill="{col}">{E(name)}</text>')
    n=int((w-22)/6.4); tl=wrap(title,n)[:2]; sl=wrap(sub,int((w-22)/5.6))[:2 if len(tl)==1 else 1]
    yy=y+30
    for t in tl: s.append(f'<text class="tt" x="{x+14}" y="{yy}">{E(t)}</text>'); yy+=14
    for t in sl: s.append(f'<text class="st" x="{x+14}" y="{yy}">{E(t)}</text>'); yy+=12.5
    return ''.join(s)
def svg(steps):
    parts=[]; y=12; prev=None
    for i,(a,t,sub,br) in enumerate(steps):
        if prev is not None: parts.append(f'<line class="ln" x1="{MX+MW/2}" y1="{prev}" x2="{MX+MW/2}" y2="{y-2}" marker-end="url(#ah)"/>')
        parts.append(box(MX,y,MW,'ok' if i==len(steps)-1 and a=='sys' and ('Solved' in t or 'Ready' in t) else 'main',a,f'{i+1}. {t}',sub))
        for j,(cond,chain) in enumerate(br):
            by=y+j*ROW; cy=by+H/2
            if j==0: parts.append(f'<line class="ln neg" x1="{MX+MW}" y1="{cy}" x2="{BX-2}" y2="{cy}" marker-end="url(#ahr)"/>')
            else: parts.append(f'<path class="ln neg" d="M{MX+MW+12},{y+H/2} V{cy} H{BX-2}" fill="none" marker-end="url(#ahr)"/>')
            cl=wrap(cond,22)[:2]
            for k,c in enumerate(cl): parts.append(f'<text class="cd" x="{(MX+MW+BX)/2+4}" y="{cy-6-12*(len(cl)-1-k)}" text-anchor="middle">{E(c)}</text>')
            for k,(kind,ac,tt,ss) in enumerate(chain):
                bx=BX+k*(BW+BG)
                if k>0: parts.append(f'<line class="ln neg" x1="{bx-BG}" y1="{cy}" x2="{bx-2}" y2="{cy}" marker-end="url(#ahr)"/>')
                parts.append(box(bx,by,BW,kind,ac,tt,ss))
        rows=max(1,len(br)); prev=y+H; y+=rows*ROW+ (8 if rows>1 else 0)
    W=BX+3*(BW+BG); Hh=y
    defs='<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" class="mk"/></marker><marker id="ahr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" class="mkr"/></marker></defs>'
    return W,Hh,defs+''.join(parts)
sections=[]
for key,name,intro,steps in FLOWS:
    W,Hh,body=svg(steps)
    nneg=sum(len(s[3]) for s in steps)
    sections.append(f'''<section class="band flow" id="{key}"><div class="head"><h2>{E(name)}</h2><p>{E(intro)}</p></div>
<figure><div class="scroll"><svg viewBox="0 0 {W} {Hh}" width="{W}" role="img" aria-label="{E(name)} flow: {len(steps)} steps on the main path, {nneg} things that can go wrong">{body}</svg></div>
<figcaption>{E(name)}: the main path runs down the left ({len(steps)} steps). Each red arrow is something that can go wrong, with what the app does next.</figcaption></figure></section>''')
legend=''.join(f'<span class="lg"><i style="background:{c}"></i>{E(n)}</span>' for k,(n,c) in ACT.items() if k!='tech')
nav=''.join(f'<a href="#{k}">{E(n)}</a>' for k,n,_,_ in FLOWS)
page=open('tpl.html').read().replace('@@LEGEND@@',legend).replace('@@NAV@@',nav).replace('@@SECTIONS@@','\n'.join(sections))
open('index.html','w').write(page); print(len(page))
