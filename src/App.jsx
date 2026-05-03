import React, { useState, useCallback, useRef, useEffect } from 'react'
import { AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'

// ── STORAGE ───────────────────────────────────────────────────────────────────
const KEYS = { user:'mm_user', sprint:'mm_sprint', logs:'mm_logs', dietPlan:'mm_diet', auth:'mm_auth', exercise:'mm_exercise' }
const load = k => { try { const v=localStorage.getItem(k); return v?JSON.parse(v):null } catch { return null } }
const save = (k,v) => { try { localStorage.setItem(k,JSON.stringify(v)) } catch {} }

// ── MOTOR METABÓLICO ──────────────────────────────────────────────────────────
const MIN_KCAL = { female:1200, male:1500 }
const STATES = { optimal:'optimal', attention:'attention', recalculating:'recalculating', recovery:'recovery' }
const SS = {
  optimal:       { color:'#34d399', bg:'rgba(52,211,153,0.08)',  border:'rgba(52,211,153,0.25)',  label:'OPTIMAL',       glow:'rgba(52,211,153,0.18)'  },
  attention:     { color:'#fbbf24', bg:'rgba(251,191,36,0.08)',  border:'rgba(251,191,36,0.25)',  label:'ATENÇÃO',       glow:'rgba(251,191,36,0.18)'  },
  recalculating: { color:'#38bdf8', bg:'rgba(56,189,248,0.08)',  border:'rgba(56,189,248,0.25)',  label:'RECALCULANDO',  glow:'rgba(56,189,248,0.18)'  },
  recovery:      { color:'#c084fc', bg:'rgba(192,132,252,0.08)', border:'rgba(192,132,252,0.25)', label:'RECOVERY MODE', glow:'rgba(192,132,252,0.18)' },
}

function runEngine({ caloriesIn, caloricLimit, currentWeight, adherenceScore, recentLogs, gender, exerciseBurn=0 }) {
  const effectiveIn = Math.max(0, caloriesIn - exerciseBurn)
  const excess = effectiveIn - caloricLimit
  if (excess <= 0) return { status:STATES.optimal, adjustment:0, redistributionDays:0, triggerRecovery:false, adjustedLimit:caloricLimit, lissMinutes:0 }
  const wf = currentWeight / 70
  const devs = recentLogs.slice(-3).map(l=>Math.max(0,l.caloriesIn-caloricLimit))
  const avg = devs.length ? devs.reduce((a,b)=>a+b,0)/devs.length : 0
  const adjExcess = (excess*(1+avg/1000))/wf
  const rDays = 2+Math.round(adherenceScore/50)
  const adj = adjExcess/rDays
  const trigger = excess > caloricLimit*0.4
  const minK = MIN_KCAL[gender]||1500
  let newLim = caloricLimit-adj, liss=0
  if (newLim<minK) { liss=Math.ceil((minK-newLim)/5); newLim=minK }
  const pct = excess/caloricLimit
  let status = STATES.recalculating
  if (pct<0.15) status=STATES.attention
  if (trigger)  status=STATES.recovery
  return { status, adjustment:adj, redistributionDays:rDays, triggerRecovery:trigger, adjustedLimit:newLim, lissMinutes:liss }
}

function calcAdherence(logs,limit) {
  if (!logs.length) return 100
  const sc = logs.slice(-7).map(l=>{ const r=l.caloriesIn/limit; if(r<=1)return 100;if(r<=1.1)return 85;if(r<=1.2)return 70;if(r<=1.4)return 50;return 30 })
  return Math.round(sc.reduce((a,b)=>a+b,0)/sc.length)
}
function calcPerf(logs,limit,pGoal) {
  if (!logs.length) return 0
  const adh=calcAdherence(logs,limit)
  const pc=Math.round((logs.filter(l=>l.proteinIn>=pGoal*0.9).length/logs.length)*100)
  const cs=Math.round((logs.filter(l=>Math.abs(l.caloriesIn-limit)<limit*0.1).length/logs.length)*100)
  return Math.round(adh*0.5+pc*0.3+cs*0.2)
}
function calcTDEE(w,h,age,gender,act=1.55) {
  const bmr = gender==='female'?10*w+6.25*h-5*age-161:10*w+6.25*h-5*age+5
  return Math.round(bmr*act)
}

// ── EXERCISE CALORIE BURN ─────────────────────────────────────────────────────
function estimateExerciseBurn({ weight=80, exercises=[] }) {
  // MET values baseados em pesquisas (Ainsworth et al., Compendium of Physical Activities)
  const MET = {
    musculacao:4.0, funcional:6.0, crossfit:8.0, corrida:9.8,
    caminhada:3.5, bike:6.8, natacao:7.0, yoga:2.5, hiit:8.5,
    futebol:7.0, basquete:6.5, tenis:7.3, outro:5.0,
  }
  let total=0
  exercises.forEach(ex=>{
    const met = MET[ex.type]||5.0
    const hrs = (ex.minutes||0)/60
    total += met * weight * hrs  // kcal = MET × kg × horas
  })
  return Math.round(total)
}

// ── ANTHROPIC API HELPERS ─────────────────────────────────────────────────────
const API_URL = 'https://api.anthropic.com/v1/messages'
const API_HEADERS = () => ({
  'Content-Type':'application/json',
  'x-api-key': import.meta.env.VITE_ANTHROPIC_API_KEY||'',
  'anthropic-version':'2023-06-01',
  'anthropic-dangerous-direct-browser-access':'true',
})

function detectMediaType(b64) {
  const h=b64.substring(0,12)
  if(h.startsWith('/9j/'))   return 'image/jpeg'
  if(h.startsWith('iVBOR'))  return 'image/png'
  if(h.startsWith('R0lGOD')) return 'image/gif'
  if(h.startsWith('UklGR'))  return 'image/webp'
  return 'image/jpeg'
}
function parseJSON(text) {
  if(!text) return null
  try { return JSON.parse(text) } catch {}
  const m=text.match(/\{[\s\S]*\}/)
  if(m) try { return JSON.parse(m[0]) } catch {}
  return null
}

async function callClaude(messages, maxTokens=800) {
  const key = import.meta.env.VITE_ANTHROPIC_API_KEY
  if(!key) throw new Error('VITE_ANTHROPIC_API_KEY não configurada. Configure no Vercel → Settings → Environment Variables.')
  const res = await fetch(API_URL, {
    method:'POST', headers:API_HEADERS(),
    body:JSON.stringify({ model:'claude-opus-4-5', max_tokens:maxTokens, messages })
  })
  if(!res.ok) {
    let detail=''; try{const e=await res.json();detail=e?.error?.message||''}catch{}
    if(res.status===401) throw new Error('API Key inválida. Verifique VITE_ANTHROPIC_API_KEY.')
    if(res.status===400) throw new Error(`Requisição inválida: ${detail}`)
    throw new Error(`Erro API (${res.status}): ${detail||'Tente novamente.'}`)
  }
  const data=await res.json()
  return data.content?.[0]?.text||''
}

// Análise de foto de refeição
async function analyzeMealImage(base64, fileType) {
  const mediaType = (() => {
    const t = fileType==='image/jpg'?'image/jpeg':fileType
    return ['image/jpeg','image/png','image/gif','image/webp'].includes(t)?t:detectMediaType(base64)
  })()
  const text = await callClaude([{ role:'user', content:[
    { type:'image', source:{ type:'base64', media_type:mediaType, data:base64 }},
    { type:'text',  text:'Você é nutricionista especialista. Analise esta refeição. Responda SOMENTE JSON válido sem texto extra:\n{"calories":450,"protein":35,"carbs":40,"fat":12,"confidence":78,"description":"Descrição da refeição"}' }
  ]}], 600)
  const parsed = parseJSON(text)
  if(!parsed||typeof parsed.calories==='undefined') throw new Error('IA não retornou dados válidos. Tente outra foto ou preencha manualmente.')
  return { calories:Number(parsed.calories)||0, protein:Number(parsed.protein)||0, carbs:Number(parsed.carbs)||0, fat:Number(parsed.fat)||0, confidence:Number(parsed.confidence)||70, description:parsed.description||'Refeição analisada' }
}

// Análise de texto/voz descrevendo refeição
async function analyzeMealText(description) {
  const text = await callClaude([{ role:'user', content:
    `Você é nutricionista especialista. O usuário descreveu o que comeu: "${description}"\nEstime os macronutrientes. Responda SOMENTE JSON válido:\n{"calories":450,"protein":35,"carbs":40,"fat":12,"confidence":72,"description":"Refeição identificada: descrição clara"}`
  }], 400)
  const parsed = parseJSON(text)
  if(!parsed||typeof parsed.calories==='undefined') throw new Error('Não consegui estimar. Tente descrever com mais detalhes ou quantidade.')
  return { calories:Number(parsed.calories)||0, protein:Number(parsed.protein)||0, carbs:Number(parsed.carbs)||0, fat:Number(parsed.fat)||0, confidence:Number(parsed.confidence)||65, description:parsed.description||description }
}

// Gerador de plano de dieta semanal
async function generateDietPlan(profile) {
  const prompt = `Você é o melhor nutricionista esportivo do Brasil, com base em evidências científicas (estudos de Layne Norton, Eric Helms, Brad Schoenfeld sobre déficit calórico, síntese proteica e preservação de massa magra).

DADOS DO PACIENTE:
- Nome: ${profile.name} | Sexo: ${profile.gender==='male'?'Masculino':'Feminino'} | Idade: ${profile.age}a
- Peso: ${profile.currentWeight}kg | Altura: ${profile.heightCm}cm | Cintura: ${profile.waistCircumCm||'?'}cm
- Meta: perder ${profile.weightToLose}kg (${profile.currentWeight}→${profile.targetWeight}kg)
- Atividade: ${profile.activityLabel} | Treinos: ${profile.trainsPerWeek}×/sem (${profile.trainType})
- Acorda: ${profile.wakeTime} | Dorme: ${profile.sleepTime}
- Trabalho: ${profile.workStyle} | Desafio: ${profile.mainChallenge}
- Restrições: ${profile.restrictions||'Nenhuma'}
- TDEE: ${profile.tdee}kcal | Limite diário: ${profile.caloricLimit}kcal | Proteína meta: ${profile.proteinGoal}g/dia

Crie um plano de dieta SEMANAL baseado em evidências científicas. JSON EXATO:
{
  "analysis": "análise clínica personalizada em 2-3 frases motivadoras",
  "weeklyEstimate": "estimativa semana 1",
  "monthlyEstimate": "estimativa mês 1",
  "tdee": ${profile.tdee},
  "caloricLimit": ${profile.caloricLimit},
  "proteinGoal": ${profile.proteinGoal},
  "scienceBasis": "base científica resumida em 1 frase (ex: déficit 400kcal/dia → 0.5kg/semana, protocolo Norton 2021)",
  "meals": [
    {"time":"06:30","name":"Ao acordar","items":["500ml água","..."],"calories":0,"protein":0,"notes":"dica"},
    {"time":"07:30","name":"Café da manhã","items":["3 ovos mexidos","2 fatias pão integral","1 banana","café preto"],"calories":380,"protein":28,"notes":"dica específica"},
    {"time":"10:00","name":"Lanche manhã","items":["..."],"calories":180,"protein":15,"notes":"dica"},
    {"time":"13:00","name":"Almoço","items":["150g frango grelhado","4 col arroz integral","1 concha feijão","salada verde livre","1 fio azeite"],"calories":520,"protein":42,"notes":"dica"},
    {"time":"16:30","name":"Pré-treino/Lanche","items":["..."],"calories":200,"protein":20,"notes":"dica"},
    {"time":"19:30","name":"Jantar","items":["..."],"calories":400,"protein":35,"notes":"dica"},
    {"time":"22:00","name":"Ceia","items":["..."],"calories":120,"protein":14,"notes":"dica"}
  ],
  "weekPlan": {
    "seg":{"focus":"foco do dia","meals":"variações específicas para segunda","training":"orientação de treino","tip":"dica do dia"},
    "ter":{"focus":"...","meals":"...","training":"...","tip":"..."},
    "qua":{"focus":"...","meals":"...","training":"...","tip":"..."},
    "qui":{"focus":"...","meals":"...","training":"...","tip":"..."},
    "sex":{"focus":"...","meals":"...","training":"...","tip":"..."},
    "sab":{"focus":"...","meals":"...","training":"...","tip":"..."},
    "dom":{"focus":"...","meals":"...","training":"...","tip":"..."}
  },
  "mealSwaps": [
    {"original":"Arroz integral","options":["Batata-doce","Quinoa","Macarrão integral"],"reason":"mesma densidade calórica"},
    {"original":"Frango grelhado","options":["Atum","Tilápia","Ovos","Carne magra"],"reason":"proteína equivalente"},
    {"original":"Banana","options":["Maçã","Pera","Laranja","Mamão"],"reason":"mesmo índice glicêmico"},
    {"original":"Whey Protein","options":["Iogurte grego","Ricota","Queijo cottage"],"reason":"alternativa natural"},
    {"original":"Brócolis","options":["Espinafre","Couve","Abobrinha","Cenoura"],"reason":"micronutrientes similares"}
  ],
  "rules": ["regra 1 baseada em evidência","regra 2","regra 3","regra 4","regra 5"],
  "supplements": [
    {"name":"Proteína Whey","dose":"30g","when":"pós-treino","why":"síntese proteica pós-exercício (Norton, 2021)"},
    {"name":"Creatina Monohidratada","dose":"5g/dia","when":"qualquer horário","why":"força +8%, preservação muscular em déficit (Rawson, 2018)"},
    {"name":"Vitamina D3 + K2","dose":"2000 UI","when":"com refeição gordurosa","why":"deficiência em 80% dos brasileiros, impacta testosterona e imunidade"}
  ]
}
Responda APENAS o JSON, sem markdown.`

  const text = await callClaude([{ role:'user', content:prompt }], 4500)
  const parsed = parseJSON(text.replace(/```json|```/g,'').trim())
  if(!parsed) throw new Error('Falha ao gerar plano')
  return parsed
}

// Fallback plan se API falhar
function buildFallbackPlan(p) {
  const lim=p.caloricLimit||1800, pg=p.proteinGoal||150
  return {
    analysis:`Plano calculado para ${p.name||'você'}. TDEE: ${p.tdee}kcal, déficit de 400kcal/dia baseado no protocolo de Mifflin-St Jeor.`,
    weeklyEstimate:`~${(400*7/7700).toFixed(2)} kg`,
    monthlyEstimate:`~${(400*30/7700).toFixed(1)} kg`,
    tdee:p.tdee, caloricLimit:lim, proteinGoal:pg,
    scienceBasis:'Déficit de 400kcal/dia = ~0.4kg/semana de gordura (Fórmula de Mifflin-St Jeor + EPOC)',
    meals:[
      {time:p.wakeTime||'06:30',name:'Ao acordar',items:['500ml água em jejum','Água com limão opcional'],calories:0,protein:0,notes:'Reidratação imediata reduz cortisol matinal.'},
      {time:'07:30',name:'Café da manhã',items:['3 ovos mexidos (ou 2 ovos + 1 clara)','2 fatias de pão integral','1 fruta (banana ou maçã)','Café preto sem açúcar'],calories:Math.round(lim*0.22),protein:Math.round(pg*0.22),notes:'Alta proteína cedo reduz fome ao longo do dia.'},
      {time:'10:00',name:'Lanche da manhã',items:['1 iogurte grego natural (170g)','1 punhado de castanhas (30g)'],calories:Math.round(lim*0.12),protein:Math.round(pg*0.12),notes:'Combinação de proteína + gordura boa = saciedade prolongada.'},
      {time:'13:00',name:'Almoço',items:['150g frango grelhado (ou peixe/carne magra)','4 colheres arroz integral','1 concha feijão','Salada verde à vontade','1 fio de azeite (10ml)'],calories:Math.round(lim*0.30),protein:Math.round(pg*0.30),notes:'Maior refeição do dia. Come devagar — leva 20min para sentir saciedade.'},
      {time:'16:30',name:'Lanche da tarde',items:['30g whey protein (ou 2 ovos cozidos)','1 fruta de baixo IG'],calories:Math.round(lim*0.12),protein:Math.round(pg*0.18),notes:'Fundamental para manter síntese proteica entre almoço e jantar.'},
      {time:'19:30',name:'Jantar',items:['150g peixe grelhado (tilápia, salmão, atum)','Legumes refogados à vontade','1 batata-doce pequena (80g)'],calories:Math.round(lim*0.20),protein:Math.round(pg*0.18),notes:'Refeição mais leve. Carboidrato complexo ajuda no sono.'},
      {time:'22:00',name:'Ceia',items:['200g iogurte grego ou 2 claras','Opcional: 1 col sopa de pasta de amendoim'],calories:Math.round(lim*0.04),protein:Math.round(pg*0.10),notes:'Proteína de digestão lenta previne catabolismo noturno.'},
    ],
    weekPlan:{
      seg:{focus:'Foco em proteína',meals:'Frango no almoço e jantar',training:'Treino de força — membros superiores',tip:'Pese a proteína crua para precisão'},
      ter:{focus:'Cardio + recuperação',meals:'Substituir frango por peixe',training:'30min caminhada rápida ou bicicleta',tip:'Água: 35ml × kg peso corporal'},
      qua:{focus:'Treino intenso',meals:'Aumentar carb pré-treino +30g',training:'Treino de força — membros inferiores',tip:'Dorme antes das 23h — GH pico entre 23h-1h'},
      qui:{focus:'Dia leve',meals:'Saladas volumosas + proteína',training:'Descanso ativo — yoga ou caminhada',tip:'Mastigar devagar reduz 20% da ingestão calórica'},
      sex:{focus:'Alta performance',meals:'Refeição de recarga controlada (+100kcal)',training:'Treino completo — full body',tip:'Semana boa? Registre na balança amanhã cedo'},
      sab:{focus:'Social consciente',meals:'Aplique a regra 80/20 em refeições sociais',training:'Esporte recreativo ou caminhada',tip:'Em restaurante: prato principal sem entrada, água com gás'},
      dom:{focus:'Reset e preparação',meals:'Meal prep para a semana — cozinhe em lote',training:'Descanso total ou alongamento',tip:'Planeje as refeições de segunda antes de dormir'},
    },
    mealSwaps:[
      {original:'Arroz integral',options:['Batata-doce','Quinoa','Macarrão integral','Inhame'],reason:'Carboidratos complexos de baixo IG'},
      {original:'Frango grelhado',options:['Atum em lata','Tilápia','Ovos','Carne moída magra 95%'],reason:'Mesma quantidade de proteína'},
      {original:'Iogurte grego',options:['Queijo cottage','Ricota','Tofu sedoso'],reason:'Proteína equivalente, lactose variável'},
      {original:'Pão integral',options:['Tapioca (50g)','Cuscuz nordestino','Aveia em flocos'],reason:'Carboidrato limpo sem ultraprocessado'},
      {original:'Castanhas',options:['Amendoim','Amêndoas','Sementes de abóbora'],reason:'Gorduras boas e saciedade similar'},
    ],
    rules:['Beba 35ml de água × kg corporal ao dia','Não fique mais de 4h sem proteína durante o dia','Priorize sono 7-9h — GH é secretado na fase profunda','Pese alimentos crus para maior precisão calórica','Em saídas sociais: proteína primeiro, carboidrato por último no prato'],
    supplements:[
      {name:'Whey Protein',dose:'30g',when:'Pós-treino ou lanche',why:'Síntese proteica máxima pós-exercício'},
      {name:'Creatina',dose:'5g/dia',when:'Qualquer horário',why:'+8% força, preserva massa em déficit'},
      {name:'Vitamina D3',dose:'2000 UI',when:'Com refeição',why:'80% dos brasileiros têm deficiência'},
    ]
  }
}

// ── ESTILOS BASE ───────────────────────────────────────────────────────────────
const T = { primary:'#eef2ff', secondary:'#7c8ca3', muted:'#3d4a5c' }

const glassCard = (extra={}) => ({
  background:'rgba(15,23,42,0.6)', backdropFilter:'blur(20px)',
  border:'1px solid rgba(255,255,255,0.08)', borderRadius:20, padding:20, ...extra
})

function PBar({ value=0, max=100, color='#34d399', h=5 }) {
  const pct=Math.min(100,Math.max(0,(value/max)*100))
  return (
    <div style={{ width:'100%', height:h, borderRadius:99, background:'rgba(255,255,255,0.06)', overflow:'hidden' }}>
      <div style={{ height:'100%', width:`${pct}%`, background:color, borderRadius:99, boxShadow:`0 0 10px ${color}55`, transition:'width 1.2s cubic-bezier(.22,.68,0,1.2)' }}/>
    </div>
  )
}

function Badge({ status }) {
  const s=SS[status]||SS.optimal
  return (
    <span style={{ display:'inline-flex', alignItems:'center', gap:7, padding:'6px 14px', borderRadius:99, background:s.bg, border:`1px solid ${s.border}`, color:s.color, fontFamily:'monospace', fontSize:10, fontWeight:700, letterSpacing:'0.15em' }}>
      <span style={{ width:7, height:7, borderRadius:'50%', background:s.color, boxShadow:`0 0 6px ${s.color}`, animation:'pulse 2.4s ease-in-out infinite', display:'inline-block' }}/>
      {s.label}
    </span>
  )
}

function Ring({ score=0, size=90, color='#38bdf8', label='PERF.' }) {
  const r=38, circ=2*Math.PI*r, off=circ-(score/100)*circ
  return (
    <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:4 }}>
      <div style={{ position:'relative', width:size, height:size }}>
        <svg width={size} height={size} viewBox="0 0 96 96" style={{ transform:'rotate(-90deg)' }}>
          <circle cx="48" cy="48" r={r} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="5"/>
          <circle cx="48" cy="48" r={r} fill="none" stroke={color} strokeWidth="5" strokeDasharray={circ} strokeDashoffset={off} strokeLinecap="round" style={{ filter:`drop-shadow(0 0 8px ${color})`, transition:'stroke-dashoffset 1.6s cubic-bezier(.22,.68,0,1.2)' }}/>
        </svg>
        <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center' }}>
          <span style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:size*0.26, color:T.primary }}>{score}</span>
        </div>
      </div>
      <span style={{ fontFamily:'monospace', fontSize:8, letterSpacing:'0.2em', textTransform:'uppercase', color:T.muted }}>{label}</span>
    </div>
  )
}

function Inp({ label, type='text', value, onChange, placeholder, min, max, step, hint, req }) {
  const [foc,setFoc]=useState(false)
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
      <div style={{ display:'flex', justifyContent:'space-between' }}>
        <label style={{ fontFamily:'monospace', fontSize:9, letterSpacing:'0.15em', textTransform:'uppercase', color:T.secondary }}>{label}{req&&<span style={{ color:'#38bdf8', marginLeft:3 }}>*</span>}</label>
        {hint&&<span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>{hint}</span>}
      </div>
      <input type={type} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder} min={min} max={max} step={step}
        onFocus={()=>setFoc(true)} onBlur={()=>setFoc(false)}
        style={{ background:foc?'rgba(56,189,248,0.05)':'rgba(255,255,255,0.04)', border:`1px solid ${foc?'rgba(56,189,248,0.5)':'rgba(255,255,255,0.08)'}`, boxShadow:foc?'0 0 0 3px rgba(56,189,248,0.08)':'none', borderRadius:12, padding:'12px 16px', color:T.primary, fontSize:14, fontFamily:'Outfit,sans-serif', width:'100%', outline:'none', transition:'all 0.2s', boxSizing:'border-box' }}/>
    </div>
  )
}

function Sel({ label, value, onChange, options, hint }) {
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
      <div style={{ display:'flex', justifyContent:'space-between' }}>
        <label style={{ fontFamily:'monospace', fontSize:9, letterSpacing:'0.15em', textTransform:'uppercase', color:T.secondary }}>{label}</label>
        {hint&&<span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>{hint}</span>}
      </div>
      <select value={value} onChange={e=>onChange(e.target.value)} style={{ background:'rgba(255,255,255,0.04)', border:'1px solid rgba(255,255,255,0.08)', borderRadius:12, padding:'12px 16px', color:T.primary, fontSize:14, fontFamily:'Outfit,sans-serif', width:'100%', outline:'none', appearance:'none', cursor:'pointer' }}>
        {options.map(o=><option key={o.value} value={o.value} style={{ background:'#0f172a' }}>{o.label}</option>)}
      </select>
    </div>
  )
}

function Btn({ children, onClick, variant='primary', disabled=false, full=false, size='md', loading=false }) {
  const pad=size==='lg'?'18px 24px':size==='sm'?'8px 16px':'13px 20px'
  const fs=size==='lg'?16:size==='sm'?12:14
  const V = {
    primary:  { bg:'linear-gradient(135deg,#0369a1,#0ea5e9)', sh:'0 4px 24px rgba(14,165,233,0.35), inset 0 1px 0 rgba(255,255,255,0.15)', color:'#fff', border:'none' },
    emerald:  { bg:'linear-gradient(135deg,#047857,#10b981)', sh:'0 4px 24px rgba(16,185,129,0.3)', color:'#fff', border:'none' },
    ghost:    { bg:'rgba(255,255,255,0.04)', sh:'none', color:T.secondary, border:'1px solid rgba(255,255,255,0.1)' },
    amber:    { bg:'linear-gradient(135deg,#92400e,#f59e0b)', sh:'0 4px 20px rgba(245,158,11,0.25)', color:'#fff', border:'none' },
    purple:   { bg:'linear-gradient(135deg,#6b21a8,#a855f7)', sh:'0 4px 20px rgba(168,85,247,0.3)', color:'#fff', border:'none' },
    danger:   { bg:'rgba(239,68,68,0.08)', sh:'none', color:'#f87171', border:'1px solid rgba(239,68,68,0.2)' },
  }
  const v=V[variant]||V.primary
  return (
    <button onClick={onClick} disabled={disabled||loading} style={{ background:disabled?'rgba(255,255,255,0.05)':v.bg, boxShadow:disabled?'none':v.sh, color:v.color, border:v.border, padding:pad, borderRadius:14, fontSize:fs, fontFamily:'Outfit,sans-serif', fontWeight:700, width:full?'100%':'auto', display:'inline-flex', alignItems:'center', justifyContent:'center', gap:8, cursor:disabled||loading?'not-allowed':'pointer', opacity:disabled?0.35:1, transition:'all 0.2s', letterSpacing:'0.01em', boxSizing:'border-box' }}>
      {loading?<span style={{ width:18,height:18,border:'2px solid rgba(255,255,255,0.3)',borderTopColor:'#fff',borderRadius:'50%',display:'inline-block',animation:'spin 0.8s linear infinite' }}/>:children}
    </button>
  )
}

function Card({ children, style={}, glow }) {
  return <div style={{ ...glassCard(), borderColor:glow?`${glow}33`:'rgba(255,255,255,0.08)', boxShadow:glow?`0 0 40px ${glow}18`:'none', ...style }}>{children}</div>
}

function Alert({ icon, title, body, color='#fbbf24' }) {
  return (
    <div style={{ padding:'14px 16px', borderRadius:16, background:`${color}0d`, border:`1px solid ${color}28`, display:'flex', gap:12, alignItems:'flex-start' }}>
      <span style={{ fontSize:18, flexShrink:0 }}>{icon}</span>
      <div>
        {title&&<div style={{ fontFamily:'monospace', fontSize:9, color, letterSpacing:'0.12em', fontWeight:700, marginBottom:4 }}>{title}</div>}
        <p style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:'#cbd5e1', lineHeight:1.6 }}>{body}</p>
      </div>
    </div>
  )
}

// ── SPLASH ─────────────────────────────────────────────────────────────────────
function Splash({ onGo }) {
  const [vis,setVis]=useState(false)
  useEffect(()=>{ setTimeout(()=>setVis(true),120) },[])
  return (
    <div style={{ minHeight:'100dvh', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', padding:'40px 24px', textAlign:'center', position:'relative', overflow:'hidden' }}>
      <div style={{ position:'fixed', inset:0, zIndex:0, overflow:'hidden' }}>
        <svg width="100%" height="100%" style={{ position:'absolute', inset:0 }} viewBox="0 0 800 900" preserveAspectRatio="xMidYMid slice">
          <defs>
            <radialGradient id="sg1" cx="50%" cy="18%" r="60%"><stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.28"/><stop offset="100%" stopColor="#030711" stopOpacity="0"/></radialGradient>
            <radialGradient id="sg2" cx="88%" cy="82%" r="50%"><stop offset="0%" stopColor="#7c3aed" stopOpacity="0.22"/><stop offset="100%" stopColor="#030711" stopOpacity="0"/></radialGradient>
            <radialGradient id="sg3" cx="8%"  cy="62%" r="45%"><stop offset="0%" stopColor="#059669" stopOpacity="0.15"/><stop offset="100%" stopColor="#030711" stopOpacity="0"/></radialGradient>
          </defs>
          <rect width="800" height="900" fill="#030711"/>
          <rect width="800" height="900" fill="url(#sg1)"/>
          <rect width="800" height="900" fill="url(#sg2)"/>
          <rect width="800" height="900" fill="url(#sg3)"/>
          {[[150,200,2,'#38bdf8',3],[650,150,1.5,'#a855f7',2.5],[700,700,2,'#34d399',4],[100,750,1.5,'#38bdf8',3.5],[400,80,1,'#fbbf24',2],[550,400,1.5,'#34d399',5]].map(([cx,cy,r,c,d],i)=>(
            <circle key={i} cx={cx} cy={cy} r={r} fill={c} opacity="0.5"><animate attributeName="opacity" values="0.3;0.9;0.3" dur={`${d}s`} repeatCount="indefinite"/></circle>
          ))}
          <line x1="0" y1="300" x2="800" y2="300" stroke="rgba(56,189,248,0.04)" strokeWidth="1"/>
          <line x1="0" y1="600" x2="800" y2="600" stroke="rgba(56,189,248,0.04)" strokeWidth="1"/>
          <line x1="200" y1="0" x2="200" y2="900" stroke="rgba(56,189,248,0.04)" strokeWidth="1"/>
          <line x1="600" y1="0" x2="600" y2="900" stroke="rgba(56,189,248,0.04)" strokeWidth="1"/>
        </svg>
      </div>
      <div style={{ position:'relative', zIndex:1, maxWidth:400, width:'100%', opacity:vis?1:0, transform:vis?'translateY(0)':'translateY(30px)', transition:'all 0.8s cubic-bezier(.22,.68,0,1.2)' }}>
        {/* Logo animado */}
        <div style={{ display:'flex', justifyContent:'center', marginBottom:32 }}>
          <div style={{ position:'relative', width:140, height:140, display:'flex', alignItems:'center', justifyContent:'center' }}>
            <div style={{ position:'absolute', inset:0, borderRadius:'50%', border:'1px solid rgba(14,165,233,0.2)', animation:'orbit-ring 8s linear infinite' }}/>
            <div style={{ position:'absolute', inset:14, borderRadius:'50%', border:'1px solid rgba(168,85,247,0.15)', animation:'orbit-ring 6s linear infinite reverse' }}/>
            <div style={{ width:80, height:80, borderRadius:24, background:'linear-gradient(145deg,#0c2542,#0ea5e9)', boxShadow:'0 0 60px rgba(14,165,233,0.5)', display:'flex', alignItems:'center', justifyContent:'center', position:'relative', zIndex:1 }}>
              <svg width="36" height="36" viewBox="0 0 24 24" fill="white"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
            </div>
            <div style={{ position:'absolute', width:10, height:10, borderRadius:'50%', background:'#38bdf8', boxShadow:'0 0 12px #38bdf8', top:'8%', left:'50%', animation:'orbit-dot 4s linear infinite' }}/>
          </div>
        </div>
        <h1 style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:'clamp(28px,7vw,42px)', lineHeight:1.1, color:T.primary, marginBottom:14, letterSpacing:'-1px' }}>
          Seu corpo tem<br/>
          <span style={{ background:'linear-gradient(135deg,#38bdf8,#818cf8)', WebkitBackgroundClip:'text', WebkitTextFillColor:'transparent' }}>potencial ilimitado.</span>
        </h1>
        <p style={{ fontFamily:'Outfit,sans-serif', fontSize:16, lineHeight:1.7, color:T.secondary, marginBottom:28 }}>
          O <strong style={{ color:T.primary }}>Motor Metabólico</strong> é seu GPS nutricional com IA — aprende seu comportamento, recalcula sua rota todo dia e nunca te pune por errar.
        </p>
        <div style={{ display:'flex', flexDirection:'column', gap:10, marginBottom:36, textAlign:'left' }}>
          {[['⚡','Plano de dieta semanal criado por IA com base científica'],['📸','Registre refeições por foto, voz ou texto em segundos'],['🏃','Calcule calorias queimadas por exercício automaticamente'],['📈','Previsão real e honesta do seu progresso'],].map(([icon,text])=>(
            <div key={text} style={{ display:'flex', alignItems:'center', gap:12 }}>
              <div style={{ width:36,height:36,borderRadius:10,flexShrink:0,background:'rgba(56,189,248,0.1)',border:'1px solid rgba(56,189,248,0.2)',display:'flex',alignItems:'center',justifyContent:'center',fontSize:16 }}>{icon}</div>
              <span style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary }}>{text}</span>
            </div>
          ))}
        </div>
        <Btn full size="lg" onClick={onGo}>Começar agora →</Btn>
        <p style={{ fontFamily:'monospace', fontSize:10, color:T.muted, marginTop:16 }}>Gratuito · Sem cartão · Sem enrolação</p>
      </div>
    </div>
  )
}

// ── AUTH ───────────────────────────────────────────────────────────────────────
function Auth({ onDone }) {
  const [name,setName]=useState('')
  const [email,setEmail]=useState('')
  const [phone,setPhone]=useState('')
  const [err,setErr]=useState('')
  const existing = load(KEYS.auth)

  // Se já tem cadastro, reconhece e volta direto
  useEffect(()=>{ if(existing){ onDone(existing) } },[])

  const go = () => {
    if(!name||!email){ setErr('Nome e e-mail são obrigatórios'); return }
    if(!email.includes('@')){ setErr('E-mail inválido'); return }
    const auth={ name, email, phone, createdAt:new Date().toISOString() }
    save(KEYS.auth,auth); onDone(auth)
  }

  return (
    <div style={{ minHeight:'100dvh', display:'flex', alignItems:'center', justifyContent:'center', padding:'40px 24px' }}>
      <div style={{ maxWidth:420, width:'100%', animation:'slide-up 0.5s ease both' }}>
        <div style={{ background:'linear-gradient(135deg,rgba(14,165,233,0.15),rgba(168,85,247,0.15))', border:'1px solid rgba(56,189,248,0.25)', borderRadius:20, padding:'20px 24px', marginBottom:24, textAlign:'center' }}>
          <div style={{ fontSize:32, marginBottom:8 }}>🔥</div>
          <h2 style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:22, color:T.primary, marginBottom:6 }}>Sua transformação começa agora.</h2>
          <p style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary, lineHeight:1.6 }}>Crie sua conta e ganhe acesso ao plano nutricional mais preciso que você já viu.</p>
        </div>
        <Card>
          <h3 style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:18, color:T.primary, marginBottom:20 }}>Criar conta gratuita</h3>
          <div style={{ display:'flex', flexDirection:'column', gap:14 }}>
            <Inp label="Seu nome" value={name} onChange={setName} placeholder="Como quer ser chamado?" req/>
            <Inp label="E-mail" type="email" value={email} onChange={setEmail} placeholder="seu@email.com" req/>
            <Inp label="WhatsApp" type="tel" value={phone} onChange={setPhone} placeholder="(00) 00000-0000" hint="opcional"/>
          </div>
          {err&&<div style={{ marginTop:12, padding:'10px 14px', borderRadius:10, background:'rgba(251,191,36,0.08)', border:'1px solid rgba(251,191,36,0.25)', color:'#fbbf24', fontFamily:'monospace', fontSize:11 }}>⚠ {err}</div>}
          <div style={{ marginTop:20 }}>
            <Btn full size="lg" onClick={go}>Criar minha conta →</Btn>
          </div>
          <p style={{ fontFamily:'monospace', fontSize:10, color:T.muted, marginTop:14, textAlign:'center', lineHeight:1.6 }}>
            📧 Seus dados ficam salvos no dispositivo por e-mail.<br/>Ao retornar, o app reconhece você automaticamente.
          </p>
        </Card>
      </div>
    </div>
  )
}

// ── ONBOARDING ─────────────────────────────────────────────────────────────────
function Onboarding({ auth, onDone }) {
  const [step,setStep]=useState(0)
  const [f,setF]=useState({ age:'', gender:'male', heightCm:'', currentWeight:'', targetWeight:'', waistCircumCm:'', activityLevel:'1.55', wakeTime:'06:30', sleepTime:'23:00', trainsPerWeek:'3', trainType:'musculação', workStyle:'office', mainChallenge:'consistency', restrictions:'', endDate:'', startDate:new Date().toISOString().slice(0,10) })
  const s=(k,v)=>setF(p=>({...p,[k]:v}))

  const actOpts=[{value:'1.2',label:'Sedentário'},{value:'1.375',label:'Leve (1–3×/sem)'},{value:'1.55',label:'Moderado (3–5×/sem)'},{value:'1.725',label:'Muito ativo (6–7×/sem)'},{value:'1.9',label:'Atleta / 2× ao dia'}]
  const tdee = f.age&&f.heightCm&&f.currentWeight ? calcTDEE(+f.currentWeight,+f.heightCm,+f.age,f.gender,+f.activityLevel) : null
  const pGoal = f.currentWeight ? Math.round(+f.currentWeight*2.2) : null
  const calLim = tdee ? tdee-400 : null
  const wLose = f.currentWeight&&f.targetWeight ? (+f.currentWeight-+f.targetWeight).toFixed(1) : null

  const steps=[
    { icon:'💪', title:`${auth.name}, vamos te conhecer de verdade.`, sub:'Dados físicos para calibrar seu metabolismo com precisão clínica.', ok:!!(f.age&&f.heightCm&&f.currentWeight&&f.targetWeight),
      body:<div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
        <Inp label="Idade" type="number" value={f.age} onChange={v=>s('age',v)} placeholder="30" hint="anos" req/>
        <Sel label="Sexo biológico" value={f.gender} onChange={v=>s('gender',v)} options={[{value:'male',label:'Masculino'},{value:'female',label:'Feminino'}]}/>
        <Inp label="Altura" type="number" value={f.heightCm} onChange={v=>s('heightCm',v)} placeholder="175" hint="cm" req/>
        <Inp label="Peso atual" type="number" value={f.currentWeight} onChange={v=>s('currentWeight',v)} placeholder="80" step="0.1" hint="kg" req/>
        <Inp label="Peso alvo" type="number" value={f.targetWeight} onChange={v=>s('targetWeight',v)} placeholder="72" step="0.1" hint="kg" req/>
        <Inp label="Cintura abdominal" type="number" value={f.waistCircumCm} onChange={v=>s('waistCircumCm',v)} placeholder="90" hint="cm"/>
        <div style={{ gridColumn:'1/-1' }}><Sel label="Nível de atividade" value={f.activityLevel} onChange={v=>s('activityLevel',v)} options={actOpts}/></div>
      </div>
    },
    { icon:'🧠', title:'Comportamento e rotina.', sub:'Quanto mais eu souber do seu dia a dia, mais preciso será o plano.', ok:true,
      body:<div style={{ display:'flex', flexDirection:'column', gap:12 }}>
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
          <Inp label="Acorda às" type="time" value={f.wakeTime} onChange={v=>s('wakeTime',v)}/>
          <Inp label="Dorme às" type="time" value={f.sleepTime} onChange={v=>s('sleepTime',v)}/>
          <Sel label="Treinos/semana" value={f.trainsPerWeek} onChange={v=>s('trainsPerWeek',v)} options={[0,1,2,3,4,5,6,7].map(n=>({value:String(n),label:n===0?'Não treino':`${n}× semana`}))}/>
          <Sel label="Tipo de treino" value={f.trainType} onChange={v=>s('trainType',v)} options={['musculação','funcional','corrida','crossfit','misto','nenhum'].map(v=>({value:v,label:v.charAt(0).toUpperCase()+v.slice(1)}))}/>
        </div>
        <Sel label="Estilo de trabalho" value={f.workStyle} onChange={v=>s('workStyle',v)} options={[{value:'office',label:'Escritório (sentado)'},{value:'remote',label:'Home office'},{value:'field',label:'Campo / em movimento'},{value:'physical',label:'Trabalho físico / braçal'}]}/>
        <Sel label="Maior desafio com dieta" value={f.mainChallenge} onChange={v=>s('mainChallenge',v)} options={[{value:'consistency',label:'Manter consistência'},{value:'hunger',label:'Controlar a fome'},{value:'social',label:'Situações sociais'},{value:'time',label:'Falta de tempo'},{value:'anxiety',label:'Comer por ansiedade'},{value:'plateau',label:'Platô'}]}/>
        <Inp label="Restrições alimentares" value={f.restrictions} onChange={v=>s('restrictions',v)} placeholder="lactose, glúten, vegetariano..." hint="opcional"/>
      </div>
    },
    { icon:'🎯', title:'Sua meta e prazo.', sub:'Sprint realista com projeções honestas baseadas na ciência.', ok:!!(f.endDate),
      body:<div style={{ display:'flex', flexDirection:'column', gap:16 }}>
        {wLose&&+wLose>0&&<div style={{ background:'linear-gradient(135deg,rgba(52,211,153,0.1),rgba(56,189,248,0.08))', border:'1px solid rgba(52,211,153,0.2)', borderRadius:16, padding:18, textAlign:'center' }}>
          <div style={{ fontFamily:'monospace', fontSize:9, color:'#34d399', letterSpacing:'0.15em', marginBottom:6 }}>META DE EMAGRECIMENTO</div>
          <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:40, color:T.primary }}>{wLose} kg</div>
          <div style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary }}>De {f.currentWeight}kg → {f.targetWeight}kg</div>
        </div>}
        {tdee&&<div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:10 }}>
          {[['TDEE',tdee,'kcal','#38bdf8'],['LIMITE',calLim,'kcal','#34d399'],['PROTEÍNA',`${pGoal}g`,'dia','#c084fc']].map(([l,v,u,c])=>(
            <div key={l} style={{ textAlign:'center', padding:14, borderRadius:14, background:`${c}0d`, border:`1px solid ${c}28` }}>
              <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:22, color:c }}>{v}</div>
              <div style={{ fontFamily:'monospace', fontSize:8, color:T.muted, marginTop:3 }}>{l} {u}</div>
            </div>
          ))}
        </div>}
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
          <Inp label="Início" type="date" value={f.startDate} onChange={v=>s('startDate',v)}/>
          <Inp label="Prazo final" type="date" value={f.endDate} onChange={v=>s('endDate',v)} req/>
        </div>
        <div style={{ padding:'14px 16px', borderRadius:14, background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.07)' }}>
          {[['Déficit diário','400 kcal','#fbbf24'],['Perda semanal',`~${(400*7/7700).toFixed(2)} kg`,'#34d399'],['Perda mensal',`~${(400*30/7700).toFixed(1)} kg`,'#34d399'],['Base científica','Mifflin-St Jeor + EPOC','#38bdf8']].map(([l,v,c])=>(
            <div key={l} style={{ display:'flex', justifyContent:'space-between', padding:'6px 0', borderBottom:'1px solid rgba(255,255,255,0.05)' }}>
              <span style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary }}>{l}</span>
              <span style={{ fontFamily:'monospace', fontSize:12, fontWeight:700, color:c }}>{v}</span>
            </div>
          ))}
        </div>
      </div>
    }
  ]
  const cur=steps[step]

  const handleDone = () => {
    const actLabel=actOpts.find(o=>o.value===f.activityLevel)?.label||''
    const user={ name:auth.name, age:+f.age, gender:f.gender, heightCm:+f.heightCm, currentWeight:+f.currentWeight, waistCircumCm:+f.waistCircumCm, baseTDEE:tdee, wakeTime:f.wakeTime, sleepTime:f.sleepTime, trainsPerWeek:+f.trainsPerWeek, trainType:f.trainType, workStyle:f.workStyle, mainChallenge:f.mainChallenge, restrictions:f.restrictions }
    const sprint={ targetWeight:+f.targetWeight, proteinGoal:pGoal, caloricLimit:calLim, startDate:f.startDate, endDate:f.endDate, weightToLose:+wLose }
    const profile={ ...user, ...sprint, tdee, activityLabel:actLabel, activityLevel:f.activityLevel }
    save(KEYS.user,user); save(KEYS.sprint,sprint); save(KEYS.logs,[])
    onDone(user,sprint,profile)
  }

  return (
    <div style={{ minHeight:'100dvh', display:'flex', alignItems:'center', justifyContent:'center', padding:'40px 20px' }}>
      <div style={{ maxWidth:480, width:'100%' }}>
        <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:28 }}>
          {steps.map((st,i)=>(<React.Fragment key={i}>
            <div style={{ width:32, height:32, borderRadius:'50%', display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'monospace', fontSize:12, fontWeight:700, flexShrink:0, background:i===step?'#0ea5e9':i<step?'#10b981':'rgba(255,255,255,0.06)', color:i<=step?'#fff':'#3d4a5c', boxShadow:i===step?'0 0 20px rgba(14,165,233,0.6)':'none', transition:'all 0.4s' }}>
              {i<step?'✓':i+1}
            </div>
            {i<steps.length-1&&<div style={{ flex:1, height:1, background:i<step?'#10b981':'rgba(255,255,255,0.08)', transition:'all 0.6s' }}/>}
          </React.Fragment>))}
        </div>
        <Card>
          <div style={{ marginBottom:20 }}>
            <div style={{ fontSize:28, marginBottom:8 }}>{cur.icon}</div>
            <h2 style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:22, color:T.primary, marginBottom:6 }}>{cur.title}</h2>
            <p style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary, lineHeight:1.6 }}>{cur.sub}</p>
          </div>
          {cur.body}
          <div style={{ display:'flex', gap:10, marginTop:24 }}>
            {step>0&&<Btn variant="ghost" onClick={()=>setStep(p=>p-1)}>← Voltar</Btn>}
            <div style={{ flex:1 }}>
              {step<steps.length-1
                ?<Btn full disabled={!cur.ok} onClick={()=>setStep(p=>p+1)}>Continuar →</Btn>
                :<Btn full variant="emerald" disabled={!cur.ok} onClick={handleDone}>⚡ Gerar meu plano</Btn>}
            </div>
          </div>
        </Card>
      </div>
    </div>
  )
}

// ── GENERATING ─────────────────────────────────────────────────────────────────
function Generating({ profile, onDone }) {
  const [phase,setPhase]=useState(0)
  const phases=['🔬 Analisando perfil metabólico...','🧬 Calculando necessidades nutricionais...','🍽️ Montando cardápio semanal personalizado...','📊 Calculando projeções de emagrecimento...','✅ Finalizando plano exclusivo...']
  useEffect(()=>{
    let i=0
    const iv=setInterval(()=>{ i++; if(i<phases.length) setPhase(i) },1400)
    generateDietPlan(profile).then(plan=>{ clearInterval(iv); save(KEYS.dietPlan,plan); setTimeout(()=>onDone(plan),600) })
      .catch(()=>{ clearInterval(iv); const fb=buildFallbackPlan(profile); save(KEYS.dietPlan,fb); setTimeout(()=>onDone(fb),400) })
    return ()=>clearInterval(iv)
  },[])
  return (
    <div style={{ minHeight:'100dvh', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', padding:40 }}>
      <div style={{ textAlign:'center', maxWidth:360 }}>
        <div style={{ position:'relative', width:120, height:120, margin:'0 auto 32px' }}>
          <svg width="120" height="120" viewBox="0 0 120 120" style={{ position:'absolute', inset:0 }}>
            <circle cx="60" cy="60" r="50" fill="none" stroke="rgba(56,189,248,0.1)" strokeWidth="4"/>
            <circle cx="60" cy="60" r="50" fill="none" stroke="#38bdf8" strokeWidth="4" strokeDasharray="314" strokeDashoffset={314-(314*(phase+1)/phases.length)} strokeLinecap="round" style={{ transform:'rotate(-90deg)', transformOrigin:'center', transition:'stroke-dashoffset 1.2s ease', filter:'drop-shadow(0 0 8px #38bdf8)' }}/>
          </svg>
          <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center' }}>
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" fill="#38bdf8" style={{ filter:'drop-shadow(0 0 6px #38bdf8)' }}/></svg>
          </div>
        </div>
        <h2 style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:24, color:T.primary, marginBottom:12 }}>Criando seu plano exclusivo</h2>
        <p style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary, marginBottom:32, lineHeight:1.6 }}>Nossa IA está analisando seus dados com base em pesquisas científicas reais.</p>
        <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
          {phases.map((p,i)=>(
            <div key={i} style={{ display:'flex', alignItems:'center', gap:12, padding:'12px 16px', borderRadius:12, background:i<=phase?'rgba(56,189,248,0.08)':'rgba(255,255,255,0.02)', border:`1px solid ${i<=phase?'rgba(56,189,248,0.2)':'rgba(255,255,255,0.05)'}`, transition:'all 0.5s', opacity:i<=phase?1:0.3 }}>
              {i<phase?<span style={{ color:'#34d399', fontSize:14 }}>✓</span>:i===phase?<span style={{ width:14,height:14,border:'2px solid #38bdf8',borderTopColor:'transparent',borderRadius:'50%',display:'inline-block',animation:'spin 0.8s linear infinite',flexShrink:0 }}/>:<span style={{ width:14,height:14,borderRadius:'50%',background:'rgba(255,255,255,0.1)',display:'inline-block',flexShrink:0 }}/>}
              <span style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:i<=phase?T.primary:T.muted }}>{p}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── DIET PLAN VIEW ─────────────────────────────────────────────────────────────
function DietView({ plan, user, onContinue, isModal=false }) {
  const [tab,setTab]=useState('meals')
  const [swapOpen,setSwapOpen]=useState(null)
  const [dayOpen,setDayOpen]=useState(null)
  const total=plan.meals?.reduce((a,m)=>a+(m.calories||0),0)||0
  const firstName=(user?.name||'').split(' ')[0]

  const days=[['seg','Segunda'],['ter','Terça'],['qua','Quarta'],['qui','Quinta'],['sex','Sexta'],['sab','Sábado'],['dom','Domingo']]

  return (
    <div style={{ padding:isModal?0:'0 0 100px' }}>
      {!isModal&&(
        <div style={{ background:'linear-gradient(180deg,rgba(14,165,233,0.15),transparent)', borderBottom:'1px solid rgba(56,189,248,0.15)', padding:'28px 20px 24px', textAlign:'center' }}>
          <div style={{ fontSize:32, marginBottom:8 }}>🎯</div>
          <h1 style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:26, color:T.primary, marginBottom:6 }}>Seu Plano Está Pronto!</h1>
          <p style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary, lineHeight:1.6, maxWidth:360, margin:'0 auto' }}>{plan.analysis}</p>
          {plan.scienceBasis&&<div style={{ marginTop:12, padding:'8px 16px', borderRadius:99, background:'rgba(56,189,248,0.07)', border:'1px solid rgba(56,189,248,0.2)', display:'inline-block' }}>
            <span style={{ fontFamily:'monospace', fontSize:10, color:'#38bdf8' }}>🔬 {plan.scienceBasis}</span>
          </div>}
        </div>
      )}

      <div style={{ padding:'20px 16px', maxWidth:480, margin:'0 auto' }}>
        {/* Estimativas */}
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginBottom:16 }}>
          <Card glow="#34d399" style={{ textAlign:'center', padding:16 }}>
            <div style={{ fontFamily:'monospace', fontSize:9, color:'#34d399', letterSpacing:'0.15em', marginBottom:6 }}>1ª SEMANA</div>
            <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:20, color:T.primary }}>{plan.weeklyEstimate}</div>
          </Card>
          <Card glow="#38bdf8" style={{ textAlign:'center', padding:16 }}>
            <div style={{ fontFamily:'monospace', fontSize:9, color:'#38bdf8', letterSpacing:'0.15em', marginBottom:6 }}>1º MÊS</div>
            <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:20, color:T.primary }}>{plan.monthlyEstimate}</div>
          </Card>
        </div>

        {/* Metas */}
        <Card style={{ marginBottom:14 }}>
          <div style={{ fontFamily:'monospace', fontSize:9, letterSpacing:'0.15em', color:T.muted, marginBottom:14 }}>METAS DIÁRIAS</div>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:10 }}>
            {[['Limite',plan.caloricLimit,'kcal','#38bdf8'],['Proteína',plan.proteinGoal,'g','#c084fc'],['Total plano',total,'kcal','#34d399']].map(([l,v,u,c])=>(
              <div key={l} style={{ textAlign:'center', padding:12, borderRadius:14, background:`${c}0d`, border:`1px solid ${c}25` }}>
                <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:20, color:c }}>{v}</div>
                <div style={{ fontFamily:'monospace', fontSize:8, color:T.muted, marginTop:3 }}>{l}<br/>{u}</div>
              </div>
            ))}
          </div>
        </Card>

        {/* E-book banner */}
        <div style={{ marginBottom:14, padding:'16px 18px', borderRadius:18, background:'linear-gradient(135deg,rgba(52,211,153,0.12),rgba(56,189,248,0.08))', border:'1px solid rgba(52,211,153,0.25)', display:'flex', alignItems:'center', gap:14 }}>
          <div style={{ fontSize:32, flexShrink:0 }}>🥤</div>
          <div style={{ flex:1 }}>
            <div style={{ fontFamily:'monospace', fontSize:9, color:'#34d399', letterSpacing:'0.12em', marginBottom:4 }}>RECURSO EXCLUSIVO — EM BREVE</div>
            <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:15, color:T.primary, marginBottom:3 }}>E-book: 30 Sucos Detox</div>
            <div style={{ fontFamily:'Outfit,sans-serif', fontSize:12, color:T.secondary }}>Receitas com evidência científica para acelerar seu resultado.</div>
          </div>
          <div style={{ padding:'6px 12px', borderRadius:99, background:'rgba(52,211,153,0.15)', border:'1px solid rgba(52,211,153,0.3)', fontFamily:'monospace', fontSize:9, color:'#34d399', flexShrink:0 }}>GRÁTIS</div>
        </div>

        {/* Tabs */}
        <div style={{ display:'flex', gap:4, padding:4, borderRadius:16, background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.07)', marginBottom:14, overflowX:'auto' }}>
          {[['meals','🍽️ Cardápio'],['week','📅 Semana'],['swaps','🔄 Substituições'],['rules','📋 Regras'],['supplements','💊 Suplementos']].map(([t,l])=>(
            <button key={t} onClick={()=>setTab(t)} style={{ flex:'0 0 auto', padding:'8px 12px', borderRadius:12, fontSize:11, fontFamily:'Outfit,sans-serif', fontWeight:600, background:tab===t?'rgba(56,189,248,0.12)':'transparent', color:tab===t?'#38bdf8':T.muted, border:tab===t?'1px solid rgba(56,189,248,0.25)':'1px solid transparent', cursor:'pointer', transition:'all 0.2s', whiteSpace:'nowrap' }}>{l}</button>
          ))}
        </div>

        {/* Tab: Cardápio */}
        {tab==='meals'&&<div style={{ display:'flex', flexDirection:'column', gap:10 }}>
          {plan.meals?.map((meal,i)=>(
            <Card key={i} style={{ padding:16 }}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:10 }}>
                <div>
                  <div style={{ fontFamily:'monospace', fontSize:10, color:T.muted, marginBottom:3 }}>{meal.time}</div>
                  <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:15, color:T.primary }}>{meal.name}</div>
                </div>
                <div style={{ textAlign:'right', flexShrink:0 }}>
                  {meal.calories>0&&<div style={{ fontFamily:'monospace', fontSize:11, fontWeight:700, color:'#38bdf8' }}>{meal.calories} kcal</div>}
                  {meal.protein>0&&<div style={{ fontFamily:'monospace', fontSize:10, color:'#c084fc' }}>{meal.protein}g prot</div>}
                </div>
              </div>
              <ul style={{ listStyle:'none', padding:0, margin:0, display:'flex', flexDirection:'column', gap:4 }}>
                {meal.items?.map((item,j)=>(
                  <li key={j} style={{ display:'flex', alignItems:'flex-start', gap:8 }}>
                    <span style={{ color:'#38bdf8', fontSize:12, marginTop:2, flexShrink:0 }}>▸</span>
                    <span style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary, lineHeight:1.5 }}>{item}</span>
                  </li>
                ))}
              </ul>
              {meal.notes&&<div style={{ marginTop:10, padding:'8px 12px', borderRadius:10, background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.06)' }}>
                <span style={{ fontFamily:'Outfit,sans-serif', fontSize:12, color:T.muted, fontStyle:'italic' }}>💡 {meal.notes}</span>
              </div>}
            </Card>
          ))}
        </div>}

        {/* Tab: Plano semanal */}
        {tab==='week'&&<div style={{ display:'flex', flexDirection:'column', gap:8 }}>
          {days.map(([k,label])=>{
            // Suporta tanto chaves em PT (seg/ter) quanto EN (mon/tue) geradas pela IA
            const enMap={seg:'mon',ter:'tue',qua:'wed',qui:'thu',sex:'fri',sab:'sat',dom:'sun'}
            const d = plan.weekPlan?.[k] || plan.weekPlan?.[enMap[k]]
            const isOpen = dayOpen===k
            return (
              <div key={k} style={{ borderRadius:16, overflow:'hidden', border:'1px solid rgba(255,255,255,0.08)' }}>
                {/* Header clicável usando div em vez de button para evitar conflito */}
                <div role="button" tabIndex={0}
                  onClick={()=>setDayOpen(isOpen?null:k)}
                  onKeyDown={e=>e.key==='Enter'&&setDayOpen(isOpen?null:k)}
                  style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'14px 16px', background:isOpen?'rgba(56,189,248,0.08)':'rgba(15,23,42,0.6)', cursor:'pointer', userSelect:'none' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                    <div style={{ width:40, height:40, borderRadius:10, background:isOpen?'rgba(56,189,248,0.2)':'rgba(56,189,248,0.08)', border:`1px solid ${isOpen?'rgba(56,189,248,0.4)':'rgba(56,189,248,0.15)'}`, display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'monospace', fontSize:10, fontWeight:700, color:'#38bdf8' }}>{label.slice(0,3).toUpperCase()}</div>
                    <div>
                      <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:14, color:T.primary }}>{label}</div>
                      <div style={{ fontFamily:'Outfit,sans-serif', fontSize:12, color:T.secondary, marginTop:2 }}>{d?.focus || (d ? 'Ver detalhes' : 'Dia livre')}</div>
                    </div>
                  </div>
                  <div style={{ width:28, height:28, borderRadius:8, background:'rgba(255,255,255,0.05)', display:'flex', alignItems:'center', justifyContent:'center', color:isOpen?'#38bdf8':T.muted, fontSize:14, transition:'transform 0.2s', transform:isOpen?'rotate(180deg)':'rotate(0deg)' }}>▼</div>
                </div>
                {/* Conteúdo expandido */}
                {isOpen&&<div style={{ padding:'16px', background:'rgba(56,189,248,0.04)', borderTop:'1px solid rgba(56,189,248,0.12)' }}>
                  {d ? (
                    <div style={{ display:'flex', flexDirection:'column', gap:12 }}>
                      {[['🍽️ Refeições do dia', d.meals||d.meal],['🏋️ Orientação de treino', d.training||d.workout],['💡 Dica do dia', d.tip||d.advice]].map(([lbl,val])=>val?(
                        <div key={lbl} style={{ padding:'12px 14px', borderRadius:12, background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.06)' }}>
                          <div style={{ fontFamily:'monospace', fontSize:9, color:'#38bdf8', letterSpacing:'0.12em', marginBottom:6 }}>{lbl}</div>
                          <div style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary, lineHeight:1.7 }}>{val}</div>
                        </div>
                      ):null)}
                    </div>
                  ):(
                    <p style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.muted }}>Nenhum detalhe disponível para este dia.</p>
                  )}
                </div>}
              </div>
            )
          })}
        </div>}

        {/* Tab: Substituições */}
        {tab==='swaps'&&<div style={{ display:'flex', flexDirection:'column', gap:10 }}>
          <div style={{ padding:'12px 14px', borderRadius:12, background:'rgba(56,189,248,0.06)', border:'1px solid rgba(56,189,248,0.15)', marginBottom:4 }}>
            <p style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary, lineHeight:1.6 }}>Toque em um alimento para ver substitutos de valor nutricional equivalente (tabelas IBGE/USDA).</p>
          </div>
          {(!plan.mealSwaps||plan.mealSwaps.length===0)&&(
            <div style={{ padding:24, textAlign:'center', color:T.muted, fontFamily:'Outfit,sans-serif', fontSize:14 }}>
              Substituições não disponíveis neste plano. Tente gerar um novo plano.
            </div>
          )}
          {plan.mealSwaps?.map((sw,i)=>{
            const isOpen = swapOpen===i
            return (
              <div key={i} style={{ borderRadius:16, overflow:'hidden', border:`1px solid ${isOpen?'rgba(52,211,153,0.3)':'rgba(255,255,255,0.08)'}` }}>
                <div role="button" tabIndex={0}
                  onClick={()=>setSwapOpen(isOpen?null:i)}
                  onKeyDown={e=>e.key==='Enter'&&setSwapOpen(isOpen?null:i)}
                  style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'14px 16px', background:isOpen?'rgba(52,211,153,0.08)':'rgba(15,23,42,0.6)', cursor:'pointer', userSelect:'none' }}>
                  <div>
                    <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:14, color:T.primary }}>{sw.original}</div>
                    <div style={{ fontFamily:'monospace', fontSize:10, color:T.muted, marginTop:3 }}>{sw.options?.length||0} opções de substituição</div>
                  </div>
                  <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                    <span style={{ fontSize:18 }}>{isOpen?'✕':'🔄'}</span>
                  </div>
                </div>
                {isOpen&&<div style={{ padding:'16px', background:'rgba(52,211,153,0.04)', borderTop:'1px solid rgba(52,211,153,0.15)' }}>
                  <div style={{ fontFamily:'monospace', fontSize:9, color:'#34d399', letterSpacing:'0.12em', marginBottom:12 }}>SUBSTITUA POR:</div>
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8, marginBottom:12 }}>
                    {(sw.options||[]).map((opt,j)=>(
                      <div key={j} style={{ padding:'10px 12px', borderRadius:10, background:'rgba(52,211,153,0.07)', border:'1px solid rgba(52,211,153,0.2)', fontFamily:'Outfit,sans-serif', fontSize:13, color:T.primary, display:'flex', alignItems:'center', gap:8 }}>
                        <span style={{ color:'#34d399', flexShrink:0 }}>✓</span> {opt}
                      </div>
                    ))}
                  </div>
                  {sw.reason&&<div style={{ padding:'8px 12px', borderRadius:10, background:'rgba(255,255,255,0.03)', fontFamily:'monospace', fontSize:10, color:T.secondary }}>📊 Por quê? {sw.reason}</div>}
                </div>}
              </div>
            )
          })}
        </div>}

        {/* Tab: Regras */}
        {tab==='rules'&&<div style={{ display:'flex', flexDirection:'column', gap:10 }}>
          {plan.rules?.map((rule,i)=>(
            <div key={i} style={{ display:'flex', gap:14, padding:16, background:'rgba(15,23,42,0.6)', border:'1px solid rgba(255,255,255,0.07)', borderRadius:16 }}>
              <div style={{ width:28,height:28,borderRadius:8,background:'rgba(56,189,248,0.1)',border:'1px solid rgba(56,189,248,0.2)',display:'flex',alignItems:'center',justifyContent:'center',fontFamily:'monospace',fontSize:11,fontWeight:700,color:'#38bdf8',flexShrink:0 }}>{i+1}</div>
              <span style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary, lineHeight:1.6 }}>{rule}</span>
            </div>
          ))}
        </div>}

        {/* Tab: Suplementos */}
        {tab==='supplements'&&<div style={{ display:'flex', flexDirection:'column', gap:10 }}>
          {plan.supplements?.map((s,i)=>(
            <Card key={i} style={{ padding:16 }}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:8 }}>
                <div>
                  <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:15, color:T.primary }}>{s.name}</div>
                  <div style={{ fontFamily:'monospace', fontSize:10, color:'#c084fc', marginTop:2 }}>{s.dose} · {s.when}</div>
                </div>
                <div style={{ fontSize:24 }}>💊</div>
              </div>
              <p style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary, lineHeight:1.5 }}>{s.why}</p>
            </Card>
          ))}
        </div>}

        {!isModal&&<div style={{ marginTop:24 }}>
          <Btn full size="lg" variant="emerald" onClick={onContinue}>⚡ Começar a usar o Motor →</Btn>
        </div>}
      </div>
    </div>
  )
}

// ── EXERCISE LOG ───────────────────────────────────────────────────────────────
const EXERCISE_TYPES=[
  {value:'musculacao',label:'💪 Musculação'},
  {value:'funcional', label:'🤸 Funcional'},
  {value:'crossfit',  label:'🏋️ CrossFit'},
  {value:'corrida',   label:'🏃 Corrida'},
  {value:'caminhada', label:'🚶 Caminhada'},
  {value:'bike',      label:'🚴 Bike/Spinning'},
  {value:'natacao',   label:'🏊 Natação'},
  {value:'hiit',      label:'⚡ HIIT'},
  {value:'yoga',      label:'🧘 Yoga'},
  {value:'futebol',   label:'⚽ Futebol'},
  {value:'outro',     label:'🎯 Outro'},
]

function ExerciseLog({ user, onBack, onSave }) {
  const today=new Date().toISOString().slice(0,10)
  const existing=load(KEYS.exercise)||{}
  const todayEx=existing[today]||{ exercises:[], totalBurn:0, notes:'' }

  const [exercises,setExercises]=useState(todayEx.exercises.length?todayEx.exercises:[{ type:'musculacao',minutes:'45',intensity:'moderado' }])
  const [notes,setNotes]=useState(todayEx.notes||'')

  const addEx=()=>setExercises(p=>[...p,{ type:'caminhada',minutes:'30',intensity:'leve' }])
  const rmEx=i=>setExercises(p=>p.filter((_,j)=>j!==i))
  const updateEx=(i,k,v)=>setExercises(p=>p.map((e,j)=>j===i?{...e,[k]:v}:e))

  const totalBurn=estimateExerciseBurn({ weight:user?.currentWeight||80, exercises:exercises.map(e=>({...e,minutes:+e.minutes||0})) })

  const handleSave=()=>{
    const data={ exercises, totalBurn, notes, date:today }
    const all={ ...existing, [today]:data }
    save(KEYS.exercise,all); onSave(data)
  }

  return (
    <div style={{ padding:'16px 16px 0', display:'flex', flexDirection:'column', gap:14 }}>
      <div style={{ display:'flex', alignItems:'center', gap:12 }}>
        <button onClick={onBack} style={{ width:40,height:40,borderRadius:12,background:'rgba(255,255,255,0.04)',border:'1px solid rgba(255,255,255,0.08)',display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M19 12H5M12 5l-7 7 7 7" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
        </button>
        <div>
          <h2 style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:20, color:T.primary }}>Registro de Exercícios</h2>
          <p style={{ fontFamily:'monospace', fontSize:10, color:T.secondary }}>{today}</p>
        </div>
      </div>

      {/* Card de queima estimada */}
      <div style={{ padding:'18px 20px', borderRadius:20, background:'linear-gradient(135deg,rgba(16,185,129,0.12),rgba(52,211,153,0.06))', border:'1px solid rgba(52,211,153,0.25)', textAlign:'center' }}>
        <div style={{ fontFamily:'monospace', fontSize:9, color:'#34d399', letterSpacing:'0.15em', marginBottom:6 }}>QUEIMA ESTIMADA HOJE</div>
        <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:48, color:'#34d399', lineHeight:1 }}>{totalBurn}</div>
        <div style={{ fontFamily:'monospace', fontSize:12, color:T.secondary, marginTop:4 }}>kcal queimadas no exercício</div>
        <div style={{ fontFamily:'Outfit,sans-serif', fontSize:12, color:T.muted, marginTop:6 }}>Baseado em MET (Ainsworth et al.) × seu peso ({user?.currentWeight||80}kg)</div>
      </div>

      {/* Lista de exercícios */}
      {exercises.map((ex,i)=>(
        <Card key={i} style={{ padding:16 }}>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:12 }}>
            <div style={{ fontFamily:'monospace', fontSize:10, color:'#38bdf8', letterSpacing:'0.12em' }}>EXERCÍCIO {i+1}</div>
            {exercises.length>1&&<button onClick={()=>rmEx(i)} style={{ background:'rgba(239,68,68,0.08)',border:'1px solid rgba(239,68,68,0.2)',borderRadius:8,padding:'4px 10px',color:'#f87171',fontSize:12,fontFamily:'Outfit,sans-serif',cursor:'pointer' }}>Remover</button>}
          </div>
          <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
            <Sel label="Tipo de exercício" value={ex.type} onChange={v=>updateEx(i,'type',v)} options={EXERCISE_TYPES}/>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
              <Inp label="Duração" type="number" value={ex.minutes} onChange={v=>updateEx(i,'minutes',v)} placeholder="45" hint="minutos"/>
              <Sel label="Intensidade" value={ex.intensity||'moderado'} onChange={v=>updateEx(i,'intensity',v)} options={[{value:'leve',label:'Leve'},{value:'moderado',label:'Moderado'},{value:'intenso',label:'Intenso'},{value:'max',label:'Máximo'}]}/>
            </div>
            <div style={{ padding:'8px 12px', borderRadius:10, background:'rgba(52,211,153,0.06)', border:'1px solid rgba(52,211,153,0.15)' }}>
              <span style={{ fontFamily:'monospace', fontSize:11, color:'#34d399' }}>~{estimateExerciseBurn({ weight:user?.currentWeight||80, exercises:[{...ex,minutes:+ex.minutes||0}] })} kcal queimadas</span>
            </div>
          </div>
        </Card>
      ))}

      <Btn variant="ghost" onClick={addEx} full>+ Adicionar exercício</Btn>

      <Card style={{ padding:16 }}>
        <Inp label="Notas adicionais" value={notes} onChange={setNotes} placeholder="Ex: Caminhei 2km para o trabalho, subi 5 lances de escada..." hint="opcional"/>
      </Card>

      <Btn full size="lg" variant="emerald" onClick={handleSave}>✓ Salvar treino do dia</Btn>
    </div>
  )
}

// ── MEAL LOG ───────────────────────────────────────────────────────────────────
function MealLog({ sprint, logs, user, onSave, onBack }) {
  const [manual,setManual]=useState({ calories:'',protein:'',carbs:'',fat:'' })
  const [vision,setVision]=useState(null)
  const [loading,setLoading]=useState(false)
  const [err,setErr]=useState('')
  const [tab,setTab]=useState('manual')
  const [preview,setPreview]=useState(null)
  const [voiceText,setVoiceText]=useState('')
  const [voiceActive,setVoiceActive]=useState(false)
  const [textDesc,setTextDesc]=useState('')
  const fileRef=useRef()
  const recognitionRef=useRef(null)

  const today=new Date().toISOString().slice(0,10)
  const existing=logs.find(l=>l.date===today)
  const exerciseData=(load(KEYS.exercise)||{})[today]
  const burned=exerciseData?.totalBurn||0

  // Cálculo de status calórico do dia
  const totalSoFar=(existing?.caloriesIn||0)
  const limit=sprint?.caloricLimit||2000
  const remaining=limit-totalSoFar
  const pct=Math.round((totalSoFar/limit)*100)
  const overBy=totalSoFar>limit?totalSoFar-limit:0
  const statusColor=totalSoFar===0?'#38bdf8':totalSoFar<=limit*0.85?'#34d399':totalSoFar<=limit?'#fbbf24':'#c084fc'
  const statusMsg=totalSoFar===0?`Você ainda não registrou nada hoje. Limite: ${limit} kcal.`
    :overBy>0?`Você passou ${overBy} kcal do limite hoje. O motor redistribuirá automaticamente.`
    :remaining<limit*0.15?`Restam apenas ${remaining} kcal para o limite de hoje. Atenção nas próximas refeições.`
    :`Você consumiu ${totalSoFar} kcal hoje. Restam ${remaining} kcal — você está bem! 🎯`

  // Voice recognition
  const startVoice=()=>{
    if(!('webkitSpeechRecognition' in window||'SpeechRecognition' in window)){
      setErr('Reconhecimento de voz não suportado neste navegador. Use Chrome.'); return
    }
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition
    const rec=new SR()
    rec.lang='pt-BR'; rec.continuous=false; rec.interimResults=false
    rec.onstart=()=>setVoiceActive(true)
    rec.onresult=e=>{ const t=e.results[0][0].transcript; setVoiceText(t); setTextDesc(t); setVoiceActive(false) }
    rec.onerror=e=>{ setVoiceActive(false); setErr(`Erro de voz: ${e.error}`) }
    rec.onend=()=>setVoiceActive(false)
    recognitionRef.current=rec; rec.start()
  }
  const stopVoice=()=>{ recognitionRef.current?.stop(); setVoiceActive(false) }

  const handleVision=async(e)=>{
    const file=e.target.files?.[0]; if(!file) return
    if(file.size>5*1024*1024){ setErr('Foto muito grande. Use imagem menor que 5MB.'); return }
    setLoading(true); setErr(''); setPreview(URL.createObjectURL(file))
    try {
      const b64=await new Promise((res,rej)=>{ const r=new FileReader(); r.onload=()=>res(r.result.split(',')[1]); r.onerror=()=>rej(new Error('Erro ao ler arquivo')); r.readAsDataURL(file) })
      const result=await analyzeMealImage(b64,file.type)
      setVision(result); setManual({ calories:String(result.calories), protein:String(result.protein), carbs:String(result.carbs), fat:String(result.fat) })
    } catch(e){ setErr(e.message||'Falha na análise.') }
    finally{ setLoading(false) }
  }

  const handleTextAnalysis=async()=>{
    if(!textDesc.trim()){ setErr('Descreva o que você comeu.'); return }
    setLoading(true); setErr('')
    try {
      const result=await analyzeMealText(textDesc)
      setVision(result); setManual({ calories:String(result.calories), protein:String(result.protein), carbs:String(result.carbs), fat:String(result.fat) })
    } catch(e){ setErr(e.message||'Falha na análise.') }
    finally{ setLoading(false) }
  }

  const handleSave=()=>{
    const kcal=+(manual.calories||0), prot=+(manual.protein||0), carbs=+(manual.carbs||0), fat=+(manual.fat||0)
    const adh=calcAdherence(logs,sprint.caloricLimit)
    const eng=runEngine({ caloriesIn:(existing?.caloriesIn||0)+kcal, caloricLimit:sprint.caloricLimit, currentWeight:user.currentWeight, adherenceScore:adh, recentLogs:logs.slice(-7), gender:user.gender, exerciseBurn:burned })
    const newLog={ date:today, caloriesIn:(existing?.caloriesIn||0)+kcal, proteinIn:(existing?.proteinIn||0)+prot, carbsIn:(existing?.carbsIn||0)+carbs, fatIn:(existing?.fatIn||0)+fat, mealsCount:(existing?.mealsCount||0)+1, alcoholCalories:0, adherenceScore:adh, status:eng.status }
    onSave(existing?logs.map(l=>l.date===today?newLog:l):[...logs,newLog])
  }

  return (
    <div style={{ padding:'16px 16px 0', display:'flex', flexDirection:'column', gap:14 }}>
      {/* Header */}
      <div style={{ display:'flex', alignItems:'center', gap:12 }}>
        <button onClick={onBack} style={{ width:40,height:40,borderRadius:12,background:'rgba(255,255,255,0.04)',border:'1px solid rgba(255,255,255,0.08)',display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M19 12H5M12 5l-7 7 7 7" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
        </button>
        <div>
          <h2 style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:20, color:T.primary }}>Registrar Refeição</h2>
          <p style={{ fontFamily:'monospace', fontSize:10, color:T.secondary }}>{today}{existing?` · refeição ${existing.mealsCount+1}`:' · primeira do dia'}</p>
        </div>
      </div>

      {/* Status calórico do dia */}
      <div style={{ padding:'16px 18px', borderRadius:18, background:`${statusColor}0d`, border:`1px solid ${statusColor}28` }}>
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:10 }}>
          <div>
            <div style={{ fontFamily:'monospace', fontSize:9, color:statusColor, letterSpacing:'0.12em', fontWeight:700, marginBottom:4 }}>STATUS DO DIA</div>
            <p style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:'#cbd5e1', lineHeight:1.6, maxWidth:260 }}>{statusMsg}</p>
          </div>
          <div style={{ textAlign:'right', flexShrink:0 }}>
            <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:28, color:statusColor, lineHeight:1 }}>{pct}%</div>
            <div style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>do limite</div>
          </div>
        </div>
        <PBar value={totalSoFar} max={limit*1.3} color={statusColor} h={6}/>
        <div style={{ display:'flex', justifyContent:'space-between', marginTop:8 }}>
          <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>Consumido: <strong style={{ color:T.primary }}>{totalSoFar} kcal</strong></span>
          <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>Limite: <strong style={{ color:T.primary }}>{limit} kcal</strong></span>
        </div>
        {burned>0&&<div style={{ marginTop:8, padding:'6px 10px', borderRadius:8, background:'rgba(52,211,153,0.1)', border:'1px solid rgba(52,211,153,0.2)' }}>
          <span style={{ fontFamily:'monospace', fontSize:10, color:'#34d399' }}>🔥 +{burned} kcal queimadas com exercícios hoje</span>
        </div>}
        {/* Metas do dia */}
        <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:8, marginTop:12 }}>
          {[['Ideal',`≤${limit} kcal`,'#34d399'],['Consumido',`${totalSoFar} kcal`,statusColor],['Restante',remaining>0?`${remaining} kcal`:`+${Math.abs(remaining)} kcal`,'#38bdf8']].map(([l,v,c])=>(
            <div key={l} style={{ textAlign:'center', padding:'8px 6px', borderRadius:10, background:'rgba(255,255,255,0.03)' }}>
              <div style={{ fontFamily:'monospace', fontWeight:700, fontSize:11, color:c }}>{v}</div>
              <div style={{ fontFamily:'monospace', fontSize:8, color:T.muted, marginTop:2 }}>{l}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Tabs de entrada */}
      <div style={{ display:'flex', gap:4, padding:4, borderRadius:16, background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.07)' }}>
        {[['manual','✏️ Manual'],['voice','🎤 Voz'],['text','💬 Texto'],['vision','📸 Foto']].map(([t,l])=>(
          <button key={t} onClick={()=>setTab(t)} style={{ flex:1, padding:'9px 4px', borderRadius:12, fontSize:11, fontFamily:'Outfit,sans-serif', fontWeight:600, background:tab===t?'rgba(56,189,248,0.12)':'transparent', color:tab===t?'#38bdf8':T.muted, border:tab===t?'1px solid rgba(56,189,248,0.25)':'1px solid transparent', cursor:'pointer', transition:'all 0.2s', whiteSpace:'nowrap' }}>{l}</button>
        ))}
      </div>

      {/* Tab: Voz */}
      {tab==='voice'&&<Card>
        <div style={{ marginBottom:14 }}>
          <div style={{ fontFamily:'monospace', fontSize:9, color:'#38bdf8', letterSpacing:'0.12em', marginBottom:6 }}>RECONHECIMENTO DE VOZ</div>
          <p style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary, lineHeight:1.6 }}>Fale o que você comeu. Ex: "Comi 2 ovos mexidos, uma fatia de pão integral e café com leite"</p>
        </div>
        <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:16, padding:'20px 0' }}>
          <button onClick={voiceActive?stopVoice:startVoice} style={{ width:80,height:80,borderRadius:'50%',background:voiceActive?'linear-gradient(135deg,#c084fc,#a855f7)':'linear-gradient(135deg,#0369a1,#0ea5e9)',boxShadow:voiceActive?'0 0 40px rgba(168,85,247,0.5)':'0 0 40px rgba(14,165,233,0.4)',border:'none',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',fontSize:28,animation:voiceActive?'pulse 1s ease-in-out infinite':'' }}>
            {voiceActive?'⏹️':'🎤'}
          </button>
          <p style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:voiceActive?'#c084fc':T.secondary }}>
            {voiceActive?'Gravando... fale agora':'Toque para falar'}
          </p>
          {voiceText&&<div style={{ width:'100%', padding:'12px 16px', borderRadius:14, background:'rgba(56,189,248,0.06)', border:'1px solid rgba(56,189,248,0.2)' }}>
            <div style={{ fontFamily:'monospace', fontSize:9, color:'#38bdf8', marginBottom:6 }}>CAPTURADO:</div>
            <p style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.primary, lineHeight:1.5 }}>"{voiceText}"</p>
          </div>}
        </div>
        {voiceText&&<Btn full onClick={handleTextAnalysis} loading={loading}>🔍 Analisar o que descrevi</Btn>}
      </Card>}

      {/* Tab: Texto */}
      {tab==='text'&&<Card>
        <div style={{ marginBottom:14 }}>
          <div style={{ fontFamily:'monospace', fontSize:9, color:'#38bdf8', letterSpacing:'0.12em', marginBottom:6 }}>DESCRIÇÃO EM TEXTO</div>
          <p style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary, lineHeight:1.6 }}>Descreva o que comeu em detalhes. Quanto mais específico, mais precisa a análise.</p>
        </div>
        <textarea value={textDesc} onChange={e=>setTextDesc(e.target.value)} placeholder='Ex: "Comi no almoço 1 prato de arroz com feijão, uma sobrecoxa de frango assada, salada de alface com tomate e uma laranja de sobremesa"' style={{ width:'100%', minHeight:100, background:'rgba(255,255,255,0.04)', border:'1px solid rgba(255,255,255,0.08)', borderRadius:12, padding:'12px 16px', color:T.primary, fontSize:14, fontFamily:'Outfit,sans-serif', resize:'vertical', outline:'none', boxSizing:'border-box' }}/>
        <div style={{ marginTop:12 }}>
          <Btn full onClick={handleTextAnalysis} loading={loading} disabled={!textDesc.trim()}>🔍 Analisar refeição</Btn>
        </div>
      </Card>}

      {/* Tab: Foto */}
      {tab==='vision'&&<Card>
        <p style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary, marginBottom:16, lineHeight:1.6 }}>Envie uma foto da refeição — a IA estima os macros automaticamente.</p>
        {preview&&<div style={{ position:'relative', overflow:'hidden', borderRadius:16, height:180, marginBottom:14 }}>
          <img src={preview} alt="preview" style={{ width:'100%', height:'100%', objectFit:'cover' }}/>
          {loading&&<div style={{ position:'absolute', inset:0, background:'rgba(3,7,17,0.8)', backdropFilter:'blur(8px)', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:10 }}>
            <span style={{ width:32,height:32,border:'2px solid #38bdf8',borderTopColor:'transparent',borderRadius:'50%',animation:'spin 0.8s linear infinite',display:'inline-block' }}/>
            <span style={{ fontFamily:'monospace', fontSize:11, color:'#38bdf8' }}>ANALISANDO...</span>
          </div>}
        </div>}
        <input ref={fileRef} type="file" accept="image/*" onChange={handleVision} style={{ display:'none' }}/>
        <Btn full onClick={()=>fileRef.current?.click()} disabled={loading}>{loading?'Processando...':'📸 Enviar foto da refeição'}</Btn>
      </Card>}

      {/* Resultado da análise IA (Voz, Texto ou Foto) */}
      {vision&&!loading&&(tab==='vision'||tab==='voice'||tab==='text')&&<div style={{ padding:16, borderRadius:18, background:'rgba(56,189,248,0.06)', border:'1px solid rgba(56,189,248,0.2)' }}>
        <div style={{ display:'flex', justifyContent:'space-between', marginBottom:8 }}>
          <span style={{ fontFamily:'monospace', fontSize:9, color:'#38bdf8', fontWeight:700, letterSpacing:'0.12em' }}>ANÁLISE IA</span>
          <div style={{ display:'flex', alignItems:'center', gap:6 }}>
            <div style={{ height:4, width:50, borderRadius:99, overflow:'hidden', background:'rgba(255,255,255,0.1)' }}>
              <div style={{ height:'100%', width:`${vision.confidence}%`, background:'#38bdf8', borderRadius:99 }}/>
            </div>
            <span style={{ fontFamily:'monospace', fontSize:9, color:'#38bdf8' }}>{vision.confidence}% confiança</span>
          </div>
        </div>
        <p style={{ fontFamily:'Outfit,sans-serif', fontSize:12, color:T.secondary, fontStyle:'italic', marginBottom:12 }}>{vision.description}</p>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:8, marginBottom:8 }}>
          {[['Kcal',vision.calories,'#38bdf8',''],['Prot',vision.protein,'#c084fc','g'],['Carbs',vision.carbs,'#fbbf24','g'],['Gord',vision.fat,'#34d399','g']].map(([l,v,c,u])=>(
            <div key={l} style={{ textAlign:'center', padding:10, borderRadius:12, background:'rgba(255,255,255,0.03)' }}>
              <div style={{ fontFamily:'monospace', fontWeight:700, fontSize:13, color:c }}>{v}{u}</div>
              <div style={{ fontFamily:'monospace', fontSize:8, color:T.muted, marginTop:2 }}>{l}</div>
            </div>
          ))}
        </div>
        <p style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>Valores copiados abaixo. Ajuste se necessário.</p>
      </div>}

      {err&&<div style={{ padding:'10px 14px', borderRadius:12, background:'rgba(251,191,36,0.08)', border:'1px solid rgba(251,191,36,0.25)', color:'#fbbf24', fontFamily:'monospace', fontSize:11 }}>⚠ {err}</div>}

      {/* Campos manuais — sempre visíveis */}
      <Card>
        <div style={{ fontFamily:'monospace', fontSize:9, letterSpacing:'0.12em', color:T.muted, marginBottom:14 }}>VALORES NUTRICIONAIS</div>
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
          <Inp label="Calorias" type="number" value={manual.calories} onChange={v=>setManual(f=>({...f,calories:v}))} placeholder="500" hint="kcal"/>
          <Inp label="Proteína" type="number" value={manual.protein}  onChange={v=>setManual(f=>({...f,protein:v}))}  placeholder="40"  hint="g"/>
          <Inp label="Carboidratos" type="number" value={manual.carbs} onChange={v=>setManual(f=>({...f,carbs:v}))}   placeholder="60"  hint="g"/>
          <Inp label="Gordura" type="number" value={manual.fat}       onChange={v=>setManual(f=>({...f,fat:v}))}      placeholder="15"  hint="g"/>
        </div>
        {existing&&<div style={{ marginTop:12, padding:'10px 14px', borderRadius:12, background:'rgba(56,189,248,0.05)', border:'1px solid rgba(56,189,248,0.15)' }}>
          <p style={{ fontFamily:'monospace', fontSize:10, color:T.secondary }}>Hoje: <strong style={{ color:T.primary }}>{existing.caloriesIn} kcal / {existing.proteinIn}g prot</strong> — será somado.</p>
        </div>}
        <div style={{ marginTop:16 }}>
          <Btn full variant="emerald" onClick={handleSave} disabled={!manual.calories}>✓ Salvar no Motor</Btn>
        </div>
      </Card>
    </div>
  )
}

// ── DASHBOARD ──────────────────────────────────────────────────────────────────
function Dashboard({ user, sprint, logs, onNavigate, dietPlan }) {
  const today=new Date().toISOString().slice(0,10)
  const todayLog=logs.find(l=>l.date===today)
  const exerciseData=(load(KEYS.exercise)||{})[today]
  const burned=exerciseData?.totalBurn||0
  const adh=calcAdherence(logs,sprint.caloricLimit)
  const perf=calcPerf(logs,sprint.caloricLimit,sprint.proteinGoal)
  const eng=todayLog?runEngine({ caloriesIn:todayLog.caloriesIn, caloricLimit:sprint.caloricLimit, currentWeight:user.currentWeight, adherenceScore:adh, recentLogs:logs.slice(-7), gender:user.gender, exerciseBurn:burned }):{ status:STATES.optimal, adjustment:0, adjustedLimit:sprint.caloricLimit, lissMinutes:0, triggerRecovery:false }
  const status=todayLog?eng.status:STATES.optimal
  const ss=SS[status]
  const spDays=sprint.endDate?Math.ceil((new Date(sprint.endDate)-new Date(sprint.startDate))/86400000):30
  const elapsed=Math.max(0,Math.ceil((new Date(today)-new Date(sprint.startDate))/86400000))
  const spPct=Math.min(100,Math.round((elapsed/spDays)*100))
  const kcalToday=todayLog?.caloriesIn||0
  const protToday=todayLog?.proteinIn||0
  const chartData=logs.slice(-14).map(l=>({ date:l.date.slice(5), kcal:l.caloriesIn, proteina:l.proteinIn }))
  const hour=new Date().getHours()
  const firstName=(user.name||'').split(' ')[0]
  const greet=hour<12?'Bom dia':hour<18?'Boa tarde':'Boa noite'

  return (
    <div style={{ display:'flex', flexDirection:'column', gap:14, padding:'16px 16px 0' }}>
      {/* Hero */}
      <div style={{ borderRadius:24, padding:'20px 20px 18px', position:'relative', overflow:'hidden', background:'rgba(10,16,36,0.65)', backdropFilter:'blur(20px)', border:`1px solid ${ss.border}`, boxShadow:`0 0 60px ${ss.glow}` }}>
        <div style={{ position:'absolute', top:0, right:0, width:200, height:150, background:`radial-gradient(ellipse at 80% 0%,${ss.color}22,transparent 70%)`, pointerEvents:'none' }}/>
        <div style={{ position:'absolute', top:0, left:20, right:20, height:1, background:`linear-gradient(90deg,transparent,${ss.color}55,transparent)` }}/>
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', position:'relative' }}>
          <div>
            <p style={{ fontFamily:'monospace', fontSize:10, color:T.muted, marginBottom:8 }}>{greet}{firstName?`, ${firstName}`:''} · {today}</p>
            <Badge status={status}/>
            <div style={{ display:'flex', alignItems:'flex-end', gap:6, marginTop:10, marginBottom:2 }}>
              <span style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:44, color:T.primary, lineHeight:1, letterSpacing:-2 }}>{kcalToday.toLocaleString()}</span>
              <span style={{ fontFamily:'monospace', fontSize:13, color:T.secondary, paddingBottom:6 }}>kcal</span>
            </div>
            <p style={{ fontFamily:'monospace', fontSize:11, color:T.secondary }}>
              limite <strong style={{ color:T.primary }}>{sprint.caloricLimit.toLocaleString()}</strong>
              {burned>0&&<span style={{ color:'#34d399' }}> · 🔥 {burned} queimados</span>}
              {eng.adjustment>0&&<span style={{ color:ss.color }}> → amanhã {Math.round(eng.adjustedLimit).toLocaleString()}</span>}
            </p>
          </div>
          <Ring score={perf} color={ss.color} label="PERF." size={86}/>
        </div>
        <div style={{ marginTop:18 }}>
          <PBar value={kcalToday} max={sprint.caloricLimit*1.4} color={ss.color} h={6}/>
          <div style={{ display:'flex', justifyContent:'space-between', marginTop:4 }}>
            <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>0 kcal</span>
            <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>limite ↑</span>
          </div>
        </div>
      </div>

      {/* Alertas */}
      {todayLog&&protToday<sprint.proteinGoal&&<Alert icon="⚠️" title="RISCO DE OXIDAÇÃO DE MASSA MAGRA" body={`Faltam ${Math.round(sprint.proteinGoal-protToday)}g de proteína hoje. Inclua uma fonte proteica na próxima refeição.`} color="#fbbf24"/>}
      {eng.lissMinutes>0&&<Alert icon="🏃" title="TRAVA DE SEGURANÇA ATIVADA" body={`${eng.lissMinutes} min de LISS cardio compensam o déficit restante sem comprometer massa magra.`} color="#c084fc"/>}
      {eng.triggerRecovery&&<div style={{ padding:'16px 20px', borderRadius:20, background:'rgba(168,85,247,0.07)', border:'1px solid rgba(168,85,247,0.28)', boxShadow:'0 0 50px rgba(168,85,247,0.12)' }}>
        <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:8 }}>
          <span style={{ width:8,height:8,borderRadius:'50%',background:'#c084fc',boxShadow:'0 0 8px #c084fc',animation:'pulse 2.4s ease-in-out infinite',display:'inline-block' }}/>
          <span style={{ fontFamily:'monospace', fontSize:10, fontWeight:700, color:'#c084fc', letterSpacing:'0.15em' }}>RECOVERY MODE ATIVADO</span>
        </div>
        <p style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:'#cbd5e1', lineHeight:1.6 }}>Desvio &gt; 40% detectado. Excesso redistribuído em <strong style={{ color:'#c084fc' }}>{eng.redistributionDays} dias</strong>. Sem punição — apenas recálculo de rota.</p>
      </div>}

      {/* Macros */}
      {/* Breakdown de Macros — detalhado com passou/faltou */}
      {(() => {
        const carbGoal  = Math.round(sprint.caloricLimit * 0.4 / 4)
        const fatGoal   = Math.round(sprint.caloricLimit * 0.3 / 9)
        const protGoal  = sprint.proteinGoal
        const carbsIn   = todayLog?.carbsIn  || 0
        const fatIn     = todayLog?.fatIn    || 0

        const macros = [
          { label:'Proteína',    val:protToday, goal:protGoal,  color:'#c084fc', unit:'g',   kcalFactor:4 },
          { label:'Carboidratos',val:carbsIn,   goal:carbGoal,  color:'#fbbf24', unit:'g',   kcalFactor:4 },
          { label:'Gordura',     val:fatIn,     goal:fatGoal,   color:'#38bdf8', unit:'g',   kcalFactor:9 },
        ]

        return (
          <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
              <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted, letterSpacing:'0.12em', textTransform:'uppercase' }}>Macronutrientes do dia</span>
              <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>{kcalToday} / {sprint.caloricLimit} kcal</span>
            </div>

            {macros.map(({ label, val, goal, color, unit, kcalFactor }) => {
              const diff     = val - goal
              const over     = diff > 0
              const pct      = Math.round((val / goal) * 100)
              const diffKcal = Math.abs(Math.round(diff * kcalFactor))
              const barColor = over ? (label==='Gordura' ? '#f87171' : label==='Carboidratos' ? '#fb923c' : color) : color
              // Aviso forte só para gordura ou carbs muito acima
              const isAlert  = over && (label==='Gordura'||label==='Carboidratos') && diff > goal * 0.2

              return (
                <div key={label} style={{ ...glassCard({ padding:'14px 16px' }), border:`1px solid ${isAlert?barColor+'44':'rgba(255,255,255,0.08)'}`, boxShadow:isAlert?`0 0 20px ${barColor}18`:'none' }}>
                  <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:10 }}>
                    {/* Label + valor */}
                    <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                      <div style={{ width:3, height:32, borderRadius:99, background:barColor, boxShadow:`0 0 8px ${barColor}` }}/>
                      <div>
                        <div style={{ fontFamily:'monospace', fontSize:9, color:T.muted, letterSpacing:'0.1em', textTransform:'uppercase' }}>{label}</div>
                        <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:22, color:T.primary, lineHeight:1.1 }}>
                          {val}<span style={{ fontSize:12, color:T.secondary, fontWeight:400 }}>{unit}</span>
                        </div>
                      </div>
                    </div>

                    {/* Status badge */}
                    <div style={{ textAlign:'right' }}>
                      <div style={{ fontFamily:'monospace', fontSize:10, fontWeight:700, color:barColor }}>
                        {pct}% da meta
                      </div>
                      <div style={{ fontFamily:'monospace', fontSize:11, fontWeight:700, marginTop:3,
                        color: over ? (isAlert ? '#f87171' : '#fb923c') : '#34d399'
                      }}>
                        {over
                          ? `▲ +${Math.abs(diff)}${unit} (${diffKcal} kcal extras)`
                          : val === 0
                          ? `— meta: ${goal}${unit}`
                          : `✓ faltam ${Math.abs(diff)}${unit}`
                        }
                      </div>
                    </div>
                  </div>

                  {/* Barra dupla: meta + consumido */}
                  <div style={{ position:'relative', height:6, borderRadius:99, background:'rgba(255,255,255,0.06)', overflow:'visible' }}>
                    {/* Barra da meta (marca) */}
                    <div style={{ position:'absolute', top:-2, left:`${Math.min(98,(goal/Math.max(val,goal,1))*100)}%`, width:2, height:10, borderRadius:1, background:'rgba(255,255,255,0.25)', zIndex:2 }}/>
                    {/* Barra do consumido */}
                    <div style={{ height:'100%', width:`${Math.min(100, (val/Math.max(val*1.1, goal))*100)}%`, borderRadius:99, background:barColor, boxShadow:`0 0 8px ${barColor}55`, transition:'width 1.2s cubic-bezier(.22,.68,0,1.2)', position:'relative', zIndex:1 }}>
                      {/* Efeito de ultrapassagem */}
                      {over&&<div style={{ position:'absolute', right:0, top:0, width:6, height:'100%', background:'rgba(255,255,255,0.4)', borderRadius:'0 99px 99px 0' }}/>}
                    </div>
                  </div>

                  <div style={{ display:'flex', justifyContent:'space-between', marginTop:5 }}>
                    <span style={{ fontFamily:'monospace', fontSize:8, color:T.muted }}>0{unit}</span>
                    <span style={{ fontFamily:'monospace', fontSize:8, color:'rgba(255,255,255,0.25)' }}>meta: {goal}{unit}</span>
                  </div>

                  {/* Alerta específico */}
                  {isAlert&&<div style={{ marginTop:8, padding:'6px 10px', borderRadius:8, background:`${barColor}12`, border:`1px solid ${barColor}30` }}>
                    <span style={{ fontFamily:'monospace', fontSize:9, color:barColor }}>
                      ⚠ {label==='Gordura'
                        ? `Gordura ${Math.abs(diff)}g acima da meta — isso representa ${diffKcal} kcal extras de alta densidade calórica.`
                        : `Carboidratos ${Math.abs(diff)}g acima — considere compensar com mais proteína nas próximas refeições.`
                      }
                    </span>
                  </div>}
                </div>
              )
            })}
          </div>
        )
      })()}

      {/* Sprint + Aderência */}
      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
        <Card style={{ padding:16 }}>
          <div style={{ display:'flex', justifyContent:'space-between', marginBottom:10 }}>
            <span style={{ fontFamily:'monospace', fontSize:8, color:T.muted, textTransform:'uppercase', letterSpacing:'0.12em' }}>Sprint</span>
            <span style={{ fontFamily:'monospace', fontSize:9, fontWeight:700, color:'#34d399' }}>{spPct}%</span>
          </div>
          <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:30, color:T.primary, lineHeight:1 }}>{elapsed}<span style={{ fontSize:13, color:T.secondary, fontWeight:400 }}> /{spDays}d</span></div>
          <div style={{ margin:'10px 0 4px' }}><PBar value={elapsed} max={spDays} color="#34d399" h={4}/></div>
          <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>Fim: {sprint.endDate}</span>
        </Card>
        <Card style={{ padding:16 }}>
          <div style={{ display:'flex', justifyContent:'space-between', marginBottom:10 }}>
            <span style={{ fontFamily:'monospace', fontSize:8, color:T.muted, textTransform:'uppercase', letterSpacing:'0.12em' }}>Aderência</span>
            <span style={{ fontFamily:'monospace', fontSize:9, fontWeight:700, color:'#38bdf8' }}>7d</span>
          </div>
          <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:30, color:T.primary, lineHeight:1 }}>{adh}<span style={{ fontSize:13, color:T.secondary, fontWeight:400 }}> /100</span></div>
          <div style={{ margin:'10px 0 4px' }}><PBar value={adh} max={100} color="#38bdf8" h={4}/></div>
          <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>TDEE: {user.baseTDEE} kcal</span>
        </Card>
      </div>

      {/* Exercício hoje */}
      {exerciseData?<div style={{ padding:'14px 16px', borderRadius:18, background:'rgba(52,211,153,0.07)', border:'1px solid rgba(52,211,153,0.2)', display:'flex', justifyContent:'space-between', alignItems:'center', cursor:'pointer' }} onClick={()=>onNavigate('exercise')}>
        <div>
          <div style={{ fontFamily:'monospace', fontSize:9, color:'#34d399', letterSpacing:'0.12em', marginBottom:4 }}>TREINO DE HOJE</div>
          <div style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary }}>{exerciseData.exercises?.map(e=>EXERCISE_TYPES.find(t=>t.value===e.type)?.label||e.type).join(' + ')}</div>
        </div>
        <div style={{ textAlign:'right' }}>
          <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:800, fontSize:24, color:'#34d399' }}>{burned}</div>
          <div style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>kcal</div>
        </div>
      </div>:<div style={{ padding:'14px 16px', borderRadius:18, background:'rgba(255,255,255,0.02)', border:'1px dashed rgba(255,255,255,0.1)', display:'flex', justifyContent:'space-between', alignItems:'center', cursor:'pointer' }} onClick={()=>onNavigate('exercise')}>
        <span style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.muted }}>+ Registrar exercícios de hoje</span>
        <span style={{ fontSize:20 }}>🏃</span>
      </div>}

      {/* Gráfico */}
      {chartData.length>0&&<Card>
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:16 }}>
          <span style={{ fontFamily:'monospace', fontSize:10, fontWeight:700, color:T.primary, letterSpacing:'0.12em' }}>HISTÓRICO CALÓRICO</span>
          <span style={{ fontFamily:'monospace', fontSize:9, color:T.muted }}>14 dias</span>
        </div>
        <ResponsiveContainer width="100%" height={150}>
          <AreaChart data={chartData} margin={{ top:4,right:0,bottom:0,left:-24 }}>
            <defs>
              <linearGradient id="gkcal" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity={0.28}/>
                <stop offset="100%" stopColor="#38bdf8" stopOpacity={0}/>
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="2 8" stroke="rgba(255,255,255,0.04)"/>
            <XAxis dataKey="date" tick={{ fill:'#3d4a5c',fontSize:10,fontFamily:'monospace' }} axisLine={false} tickLine={false}/>
            <YAxis tick={{ fill:'#3d4a5c',fontSize:10,fontFamily:'monospace' }} axisLine={false} tickLine={false}/>
            <Tooltip contentStyle={{ background:'rgba(8,15,32,0.95)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:12,fontFamily:'monospace',fontSize:11 }}/>
            <ReferenceLine y={sprint.caloricLimit} stroke="#34d399" strokeDasharray="4 6" strokeOpacity={0.5}/>
            <Area type="monotone" dataKey="kcal" stroke="#38bdf8" strokeWidth={2} fill="url(#gkcal)" dot={false}/>
          </AreaChart>
        </ResponsiveContainer>
      </Card>}

      {/* Atalho dieta */}
      {dietPlan&&<div style={{ padding:'14px 16px', borderRadius:18, background:'rgba(52,211,153,0.07)', border:'1px solid rgba(52,211,153,0.2)', display:'flex', justifyContent:'space-between', alignItems:'center', cursor:'pointer' }} onClick={()=>onNavigate('diet')}>
        <div>
          <div style={{ fontFamily:'monospace', fontSize:9, color:'#34d399', letterSpacing:'0.12em', marginBottom:4 }}>SEU PLANO DE DIETA</div>
          <div style={{ fontFamily:'Outfit,sans-serif', fontSize:13, color:T.secondary }}>Ver cardápio, substituições e regras →</div>
        </div>
        <span style={{ fontSize:24 }}>🍽️</span>
      </div>}

      <Btn full size="lg" onClick={()=>onNavigate('log')}>+ Registrar refeição</Btn>
    </div>
  )
}

// ── HISTORY ────────────────────────────────────────────────────────────────────
function History({ logs, sprint, onBack }) {
  const sorted=[...logs].sort((a,b)=>b.date.localeCompare(a.date))
  return (
    <div style={{ padding:'16px 16px 0', display:'flex', flexDirection:'column', gap:12 }}>
      <div style={{ display:'flex', alignItems:'center', gap:12 }}>
        <button onClick={onBack} style={{ width:40,height:40,borderRadius:12,background:'rgba(255,255,255,0.04)',border:'1px solid rgba(255,255,255,0.08)',display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M19 12H5M12 5l-7 7 7 7" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
        </button>
        <div>
          <h2 style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:20, color:T.primary }}>Histórico</h2>
          <p style={{ fontFamily:'monospace', fontSize:10, color:T.secondary }}>{logs.length} entradas</p>
        </div>
      </div>
      {sorted.length===0&&<Card style={{ textAlign:'center', padding:40 }}>
        <div style={{ fontSize:32, marginBottom:10, opacity:0.3 }}>◎</div>
        <p style={{ fontFamily:'Outfit,sans-serif', fontSize:14, color:T.secondary }}>Nenhum registro ainda.</p>
      </Card>}
      {sorted.map(log=>{ const ss=SS[log.status]||SS.optimal; return (
        <Card key={log.date} style={{ borderColor:log.status!=='optimal'?ss.border:'rgba(255,255,255,0.08)', padding:16 }}>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:12 }}>
            <span style={{ fontFamily:'monospace', fontSize:12, color:T.primary, fontWeight:700 }}>{log.date}</span>
            <Badge status={log.status||STATES.optimal}/>
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:8 }}>
            {[[log.caloriesIn,'kcal',ss.color],[log.proteinIn+'g','prot','#c084fc'],[log.carbsIn+'g','carbs','#fbbf24'],[log.fatIn+'g','gord','#38bdf8']].map(([v,l,c])=>(
              <div key={l} style={{ textAlign:'center', padding:'8px 4px', borderRadius:10, background:'rgba(255,255,255,0.02)' }}>
                <div style={{ fontFamily:'monospace', fontWeight:700, fontSize:12, color:c }}>{v}</div>
                <div style={{ fontFamily:'monospace', fontSize:8, color:T.muted, marginTop:2 }}>{l}</div>
              </div>
            ))}
          </div>
          <div style={{ marginTop:10 }}><PBar value={log.caloriesIn} max={sprint.caloricLimit*1.4} color={ss.color} h={3}/></div>
        </Card>
      )})}
    </div>
  )
}

// ── SETTINGS ───────────────────────────────────────────────────────────────────
function Settings({ user, sprint, onBack, onReset, onUpdate }) {
  const [w,setW]=useState(String(user.currentWeight))
  const [saved,setSaved]=useState(false)
  const go=()=>{ const nu={...user,currentWeight:+w,baseTDEE:calcTDEE(+w,user.heightCm,user.age,user.gender)}; onUpdate(nu); setSaved(true); setTimeout(()=>setSaved(false),2000) }
  return (
    <div style={{ padding:'16px 16px 0', display:'flex', flexDirection:'column', gap:14 }}>
      <div style={{ display:'flex', alignItems:'center', gap:12 }}>
        <button onClick={onBack} style={{ width:40,height:40,borderRadius:12,background:'rgba(255,255,255,0.04)',border:'1px solid rgba(255,255,255,0.08)',display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M19 12H5M12 5l-7 7 7 7" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
        </button>
        <div>
          <h2 style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:20, color:T.primary }}>Configurações</h2>
          {user.name&&<p style={{ fontFamily:'monospace', fontSize:10, color:T.secondary }}>{user.name} · {user.email||''}</p>}
        </div>
      </div>
      <Card>
        <div style={{ fontFamily:'monospace', fontSize:9, letterSpacing:'0.15em', color:T.muted, marginBottom:14 }}>ATUALIZAR PESO</div>
        <div style={{ display:'flex', gap:10, alignItems:'flex-end' }}>
          <div style={{ flex:1 }}><Inp label="Peso atual" type="number" value={w} onChange={setW} step="0.1" hint="kg"/></div>
          <Btn variant={saved?'emerald':'primary'} onClick={go}>{saved?'✓ Salvo':'Salvar'}</Btn>
        </div>
      </Card>
      <Card>
        <div style={{ fontFamily:'monospace', fontSize:9, letterSpacing:'0.15em', color:T.muted, marginBottom:14 }}>SPRINT ATUAL</div>
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
          {[['Limite',`${sprint.caloricLimit} kcal`,'#38bdf8'],['Proteína',`${sprint.proteinGoal}g/dia`,'#c084fc'],['Peso alvo',`${sprint.targetWeight} kg`,'#34d399'],['Término',sprint.endDate,'#fbbf24']].map(([l,v,c])=>(
            <div key={l} style={{ padding:12, borderRadius:12, background:'rgba(255,255,255,0.02)' }}>
              <div style={{ fontFamily:'monospace', fontSize:8, color:T.muted, marginBottom:4 }}>{l}</div>
              <div style={{ fontFamily:'monospace', fontWeight:700, fontSize:13, color:c }}>{v}</div>
            </div>
          ))}
        </div>
      </Card>
      <Card>
        <div style={{ fontFamily:'monospace', fontSize:9, letterSpacing:'0.15em', color:T.muted, marginBottom:14 }}>BIOMETRIA</div>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:10 }}>
          {[['Idade',`${user.age}a`],['Sexo',user.gender==='male'?'Masc.':'Fem.'],['Altura',`${user.heightCm}cm`],['Peso',`${user.currentWeight}kg`],['TDEE',`${user.baseTDEE}kcal`],['Cintura',`${user.waistCircumCm||'?'}cm`]].map(([l,v])=>(
            <div key={l} style={{ padding:12, borderRadius:12, background:'rgba(255,255,255,0.02)', textAlign:'center' }}>
              <div style={{ fontFamily:'Outfit,sans-serif', fontWeight:700, fontSize:14, color:T.primary }}>{v}</div>
              <div style={{ fontFamily:'monospace', fontSize:8, color:T.muted, marginTop:2 }}>{l}</div>
            </div>
          ))}
        </div>
      </Card>
      <Card><Btn full variant="danger" onClick={onReset}>Resetar Motor — apagar todos os dados</Btn></Card>
    </div>
  )
}

// ── NAV ────────────────────────────────────────────────────────────────────────
function Nav({ page, onNavigate }) {
  const items=[
    { id:'dashboard', label:'Home',    icon:c=><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M3 12L12 4l9 8" stroke={c} strokeWidth="1.8" strokeLinecap="round"/><path d="M5 10v9a1 1 0 001 1h4v-4h4v4h4a1 1 0 001-1v-9" stroke={c} strokeWidth="1.8" strokeLinecap="round"/></svg> },
    { id:'log',       label:'Log',     icon:c=><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke={c} strokeWidth="1.8"/><path d="M12 8v8M8 12h8" stroke={c} strokeWidth="1.8" strokeLinecap="round"/></svg> },
    { id:'exercise',  label:'Treino',  icon:c=><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M6 4v16M18 4v16M3 8h4M17 8h4M3 16h4M17 16h4" stroke={c} strokeWidth="1.8" strokeLinecap="round"/></svg> },
    { id:'diet',      label:'Dieta',   icon:c=><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M3 6h18M3 12h18M3 18h12" stroke={c} strokeWidth="1.8" strokeLinecap="round"/></svg> },
    { id:'settings',  label:'Config',  icon:c=><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="3" stroke={c} strokeWidth="1.8"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2" stroke={c} strokeWidth="1.8" strokeLinecap="round"/></svg> },
  ]
  return (
    <nav style={{ position:'fixed', bottom:0, left:0, right:0, zIndex:50, padding:'6px 12px max(16px,env(safe-area-inset-bottom))' }}>
      <div style={{ maxWidth:500, margin:'0 auto', display:'flex', justifyContent:'space-around', borderRadius:22, padding:'6px 4px', background:'rgba(5,10,24,0.92)', backdropFilter:'blur(32px)', border:'1px solid rgba(255,255,255,0.09)', boxShadow:'0 -2px 40px rgba(0,0,0,0.6)' }}>
        {items.map(({ id,icon,label })=>{
          const active=page===id; const c=active?'#38bdf8':'#3d4a5c'
          return (
            <button key={id} onClick={()=>onNavigate(id)} style={{ display:'flex',flexDirection:'column',alignItems:'center',gap:3,padding:'8px 10px',borderRadius:14,background:active?'rgba(56,189,248,0.1)':'transparent',cursor:'pointer',border:'none',minWidth:48,position:'relative' }}>
              {icon(c)}
              <span style={{ fontFamily:'monospace', fontSize:8, letterSpacing:'0.1em', color:c }}>{label}</span>
              {active&&<span style={{ position:'absolute',bottom:-1,left:'50%',transform:'translateX(-50%)',width:20,height:2,borderRadius:99,background:'#38bdf8',boxShadow:'0 0 10px #38bdf8' }}/>}
            </button>
          )
        })}
      </div>
    </nav>
  )
}

// ── APP ROOT ───────────────────────────────────────────────────────────────────
export default function App() {
  const [screen,setScreen]=useState(()=>{
    const auth=load(KEYS.auth); const user=load(KEYS.user); const sprint=load(KEYS.sprint); const diet=load(KEYS.dietPlan)
    if(auth&&user&&sprint) return 'app'
    return 'splash'
  })
  const [auth,    setAuth]    =useState(()=>load(KEYS.auth))
  const [user,    setUser]    =useState(()=>load(KEYS.user))
  const [sprint,  setSprint]  =useState(()=>load(KEYS.sprint))
  const [logs,    setLogs]    =useState(()=>load(KEYS.logs)||[])
  const [diet,    setDiet]    =useState(()=>load(KEYS.dietPlan))
  const [profile, setProfile] =useState(null)
  const [page,    setPage]    =useState('dashboard')
  const [exData,  setExData]  =useState(null)

  const saveLogs=useCallback((u)=>{ setLogs(u); save(KEYS.logs,u); setPage('dashboard') },[])
  const updateUser=useCallback((u)=>{ setUser(u); save(KEYS.user,u) },[])
  const handleReset=useCallback(()=>{
    if(!window.confirm('Apagar todos os dados? Esta ação não pode ser desfeita.')) return
    Object.values(KEYS).forEach(k=>localStorage.removeItem(k))
    setAuth(null);setUser(null);setSprint(null);setLogs([]);setDiet(null);setScreen('splash')
  },[])

  const bgStyle={ minHeight:'100dvh', position:'relative', background:'linear-gradient(180deg,#03060f 0%,#060913 50%,#07091a 100%)' }

  const globalStyles=`
    *{box-sizing:border-box;margin:0;padding:0}
    :root{--tp:#eef2ff;--ts:#7c8ca3;--tm:#3d4a5c}
    body{background:#030711;-webkit-font-smoothing:antialiased;font-family:'Outfit',sans-serif}
    ::-webkit-scrollbar{width:3px}::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.08);border-radius:2px}
    button{-webkit-tap-highlight-color:transparent}
    button:active:not(:disabled){opacity:0.85;transform:scale(0.97)}
    @keyframes spin{to{transform:rotate(360deg)}}
    @keyframes pulse{0%,100%{opacity:1}50%{opacity:0.35}}
    @keyframes slide-up{from{transform:translateY(20px);opacity:0}to{transform:translateY(0);opacity:1}}
    @keyframes orbit-ring{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
    @keyframes orbit-dot{from{transform:rotate(0deg) translateX(55px)}to{transform:rotate(360deg) translateX(55px)}}
  `

  if(screen==='splash') return <div style={bgStyle}><style>{globalStyles}</style><Splash onGo={()=>setScreen('auth')}/></div>
  if(screen==='auth')   return <div style={bgStyle}><style>{globalStyles}</style><Auth onDone={a=>{ setAuth(a); const u=load(KEYS.user); const s=load(KEYS.sprint); if(u&&s){ setUser(u); setSprint(s); setScreen('app') } else setScreen('onboarding') }}/></div>
  if(screen==='onboarding') return <div style={bgStyle}><style>{globalStyles}</style><Onboarding auth={auth} onDone={(u,s,p)=>{ setUser(u); setSprint(s); setProfile(p); setScreen('generating') }}/></div>
  if(screen==='generating') return <div style={bgStyle}><style>{globalStyles}</style><Generating profile={profile} onDone={plan=>{ setDiet(plan); setScreen('dietPreview') }}/></div>
  if(screen==='dietPreview') return <div style={bgStyle}><style>{globalStyles}</style><DietView plan={diet} user={user||{}} onContinue={()=>setScreen('app')}/></div>

  return (
    <div style={bgStyle}>
      <style>{globalStyles}</style>
      <header style={{ position:'sticky',top:0,zIndex:40,padding:'max(14px,env(safe-area-inset-top)) 16px 12px',background:'rgba(3,7,17,0.85)',backdropFilter:'blur(32px)',borderBottom:'1px solid rgba(255,255,255,0.06)' }}>
        <div style={{ maxWidth:500,margin:'0 auto',display:'flex',alignItems:'center',justifyContent:'space-between' }}>
          <div style={{ display:'flex',alignItems:'center',gap:10 }}>
            <div style={{ width:32,height:32,borderRadius:10,background:'linear-gradient(145deg,#0c2542,#0ea5e9)',boxShadow:'0 0 18px rgba(14,165,233,0.4)',display:'flex',alignItems:'center',justifyContent:'center' }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="white"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
            </div>
            <div>
              <div style={{ fontFamily:'Outfit,sans-serif',fontWeight:700,fontSize:15,color:T.primary,lineHeight:1 }}>Motor Metabólico</div>
              <div style={{ fontFamily:'monospace',fontSize:8,color:T.muted,letterSpacing:'0.15em',marginTop:1 }}>GPS ADAPTATIVO</div>
            </div>
          </div>
          <div style={{ display:'flex',alignItems:'center',gap:10 }}>
            {user?.name&&<span style={{ fontFamily:'Outfit,sans-serif',fontSize:13,color:T.secondary }}>{user.name.split(' ')[0]}</span>}
            <div style={{ fontFamily:'monospace',fontSize:12,fontWeight:700,color:T.primary }}>{user?.currentWeight}kg</div>
            <span style={{ width:8,height:8,borderRadius:'50%',background:'#38bdf8',boxShadow:'0 0 8px #38bdf8',animation:'pulse 2.4s ease-in-out infinite',display:'inline-block' }}/>
          </div>
        </div>
      </header>

      <main style={{ maxWidth:500,margin:'0 auto',paddingBottom:120 }}>
        {page==='dashboard'&&<Dashboard user={user} sprint={sprint} logs={logs} onNavigate={setPage} dietPlan={diet}/>}
        {page==='log'      &&<MealLog sprint={sprint} logs={logs} user={user} onSave={saveLogs} onBack={()=>setPage('dashboard')}/>}
        {page==='exercise' &&<ExerciseLog user={user} onBack={()=>setPage('dashboard')} onSave={d=>{ setExData(d); setPage('dashboard') }}/>}
        {page==='diet'     &&diet&&<DietView plan={diet} user={user||{}} onContinue={()=>setPage('dashboard')} isModal/>}
        {page==='history'  &&<History logs={logs} sprint={sprint} onBack={()=>setPage('dashboard')}/>}
        {page==='settings' &&<Settings user={user} sprint={sprint} onBack={()=>setPage('dashboard')} onReset={handleReset} onUpdate={updateUser}/>}
      </main>

      <Nav page={page} onNavigate={setPage}/>
    </div>
  )
}
