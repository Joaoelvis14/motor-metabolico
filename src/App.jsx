import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  LineChart, Line, AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine
} from 'recharts'

// ─────────────────────────────────────────────
// CONSTANTES
// ─────────────────────────────────────────────
const MIN_KCAL_FEMALE = 1200
const MIN_KCAL_MALE = 1500
const STATES = { optimal: 'optimal', attention: 'attention', recalculating: 'recalculating', recovery: 'recovery' }

const STATE_STYLES = {
  optimal:      { color: '#10b981', bg: 'rgba(16,185,129,0.1)', border: 'rgba(16,185,129,0.3)', label: 'OPTIMAL', dot: 'bg-emerald-500' },
  attention:    { color: '#f59e0b', bg: 'rgba(245,158,11,0.1)', border: 'rgba(245,158,11,0.3)', label: 'ATENÇÃO', dot: 'bg-amber-500' },
  recalculating:{ color: '#3b82f6', bg: 'rgba(59,130,246,0.1)', border: 'rgba(59,130,246,0.3)', label: 'RECALCULANDO', dot: 'bg-blue-500' },
  recovery:     { color: '#a855f7', bg: 'rgba(168,85,247,0.1)', border: 'rgba(168,85,247,0.3)', label: 'RECOVERY', dot: 'bg-purple-500' },
}

// ─────────────────────────────────────────────
// MOTOR DE RECÁLCULO
// ─────────────────────────────────────────────
function runMetabolicEngine({ caloriesIn, caloricLimit, currentWeight, adherenceScore, recentLogs, gender }) {
  const excess = caloriesIn - caloricLimit
  if (excess <= 0) return { status: STATES.optimal, adjustment: 0, redistributionDays: 0, triggerRecovery: false, proteinWarning: false, adjustedLimit: caloricLimit }

  const weightFactor = currentWeight / 70
  const recentDeviations = recentLogs.slice(-3).map(l => Math.max(0, l.caloriesIn - caloricLimit))
  const recentDeviationAverage = recentDeviations.length ? recentDeviations.reduce((a, b) => a + b, 0) / recentDeviations.length : 0
  const adaptiveFactor = 1 + (recentDeviationAverage / 1000)
  const adjustedExcess = (excess * adaptiveFactor) / weightFactor
  const redistributionDays = 2 + Math.round(adherenceScore / 50)
  const dailyAdjustment = adjustedExcess / redistributionDays
  const triggerRecovery = excess > caloricLimit * 0.4

  const minKcal = gender === 'female' ? MIN_KCAL_FEMALE : MIN_KCAL_MALE
  let newLimit = caloricLimit - dailyAdjustment
  let lissMinutes = 0
  if (newLimit < minKcal) {
    const deficit = minKcal - newLimit
    lissMinutes = Math.ceil(deficit / 5)
    newLimit = minKcal
  }

  const pctExcess = excess / caloricLimit
  let status = STATES.recalculating
  if (pctExcess < 0.15) status = STATES.attention
  if (triggerRecovery) status = STATES.recovery

  return { status, adjustment: dailyAdjustment, redistributionDays, triggerRecovery, adjustedLimit: newLimit, lissMinutes }
}

function calcAdherenceScore(logs, caloricLimit) {
  if (!logs.length) return 100
  const recent = logs.slice(-7)
  const scores = recent.map(l => {
    const ratio = l.caloriesIn / caloricLimit
    if (ratio <= 1) return 100
    if (ratio <= 1.1) return 85
    if (ratio <= 1.2) return 70
    if (ratio <= 1.4) return 50
    return 30
  })
  return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
}

function calcPerformanceScore(logs, caloricLimit, proteinGoal) {
  if (!logs.length) return 0
  const adherenceScore = calcAdherenceScore(logs, caloricLimit)
  const proteinDays = logs.filter(l => l.proteinIn >= proteinGoal * 0.9)
  const proteinConsistency = Math.round((proteinDays.length / logs.length) * 100)
  const stableDays = logs.filter(l => Math.abs(l.caloriesIn - caloricLimit) < caloricLimit * 0.1)
  const caloricStability = Math.round((stableDays.length / logs.length) * 100)
  return Math.round(adherenceScore * 0.5 + proteinConsistency * 0.3 + caloricStability * 0.2)
}

function calcTDEE(weight, height, age, gender, activity = 1.55) {
  const bmr = gender === 'female'
    ? 10 * weight + 6.25 * height - 5 * age - 161
    : 10 * weight + 6.25 * height - 5 * age + 5
  return Math.round(bmr * activity)
}

// ─────────────────────────────────────────────
// STORAGE
// ─────────────────────────────────────────────
const KEYS = { user: 'mm_user', sprint: 'mm_sprint', logs: 'mm_logs', history: 'mm_history' }
const load = k => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null } catch { return null } }
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }

// ─────────────────────────────────────────────
// VISION API — proxy seguro via Vercel Function
// ─────────────────────────────────────────────
async function analyzeMealImage(base64Image, mediaType = 'image/jpeg') {
  const response = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base64Image, mediaType })
  })
  if (!response.ok) throw new Error(`Erro ${response.status}`)
  return response.json()
}

// ─────────────────────────────────────────────
// COMPONENTES UI BASE
// ─────────────────────────────────────────────
function StateBadge({ status }) {
  const s = STATE_STYLES[status] || STATE_STYLES.optimal
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-mono font-bold tracking-widest"
      style={{ background: s.bg, border: `1px solid ${s.border}`, color: s.color }}>
      <span className="w-1.5 h-1.5 rounded-full animate-pulse-glow" style={{ background: s.color }} />
      {s.label}
    </span>
  )
}

function MetricCard({ label, value, unit, sub, accent, className = '' }) {
  return (
    <div className={`glass rounded-lg p-4 flex flex-col gap-1 ${className}`}>
      <span className="text-xs text-gray-500 uppercase tracking-widest font-mono">{label}</span>
      <div className="flex items-end gap-1.5">
        <span className="text-2xl font-mono font-bold" style={{ color: accent || '#fff' }}>{value}</span>
        {unit && <span className="text-sm text-gray-400 mb-0.5">{unit}</span>}
      </div>
      {sub && <span className="text-xs text-gray-500">{sub}</span>}
    </div>
  )
}

function ProgressBar({ value, max, color = '#10b981', height = 6 }) {
  const pct = Math.min(100, Math.round((value / max) * 100))
  return (
    <div className="w-full rounded-full overflow-hidden" style={{ height, background: 'rgba(255,255,255,0.06)' }}>
      <div className="h-full rounded-full transition-all duration-700" style={{ width: `${pct}%`, background: color }} />
    </div>
  )
}

function SectionHeader({ title, sub }) {
  return (
    <div className="mb-4">
      <h2 className="text-sm font-mono font-bold text-white tracking-widest uppercase">{title}</h2>
      {sub && <p className="text-xs text-gray-500 mt-0.5">{sub}</p>}
    </div>
  )
}

function Input({ label, type = 'text', value, onChange, placeholder, min, max, step }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs text-gray-400 font-mono uppercase tracking-wider">{label}</label>
      <input
        type={type} value={value} onChange={e => onChange(e.target.value)}
        placeholder={placeholder} min={min} max={max} step={step}
        className="bg-transparent border border-gray-700 rounded px-3 py-2 text-white text-sm font-mono focus:outline-none focus:border-blue-500 transition-colors placeholder-gray-600"
      />
    </div>
  )
}

function Select({ label, value, onChange, options }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs text-gray-400 font-mono uppercase tracking-wider">{label}</label>
      <select value={value} onChange={e => onChange(e.target.value)}
        className="bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm font-mono focus:outline-none focus:border-blue-500 transition-colors">
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  )
}

function Btn({ children, onClick, variant = 'primary', className = '', disabled = false }) {
  const base = 'px-4 py-2 rounded text-sm font-mono font-bold tracking-wider transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed'
  const variants = {
    primary: 'bg-blue-600 hover:bg-blue-500 text-white',
    emerald: 'bg-emerald-600 hover:bg-emerald-500 text-white',
    ghost: 'border border-gray-700 hover:border-gray-500 text-gray-300 hover:text-white',
    amber: 'bg-amber-600 hover:bg-amber-500 text-white',
    purple: 'bg-purple-600 hover:bg-purple-500 text-white',
  }
  return (
    <button onClick={onClick} disabled={disabled} className={`${base} ${variants[variant]} ${className}`}>
      {children}
    </button>
  )
}

// ─────────────────────────────────────────────
// SETUP WIZARD
// ─────────────────────────────────────────────
function SetupWizard({ onComplete }) {
  const [step, setStep] = useState(0)
  const [form, setForm] = useState({
    age: '', gender: 'male', heightCm: '', currentWeight: '', waistCircumCm: '',
    targetWeight: '', startDate: new Date().toISOString().slice(0, 10),
    endDate: '', activityLevel: '1.55',
  })

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  const tdee = form.age && form.heightCm && form.currentWeight
    ? calcTDEE(+form.currentWeight, +form.heightCm, +form.age, form.gender, +form.activityLevel)
    : null

  const proteinGoal = form.currentWeight ? Math.round(+form.currentWeight * 2.2) : null
  const caloricLimit = tdee ? tdee - 400 : null

  const handleComplete = () => {
    const user = { age: +form.age, gender: form.gender, heightCm: +form.heightCm, currentWeight: +form.currentWeight, waistCircumCm: +form.waistCircumCm, baseTDEE: tdee }
    const sprint = { targetWeight: +form.targetWeight, proteinGoal, caloricLimit, startDate: form.startDate, endDate: form.endDate }
    save(KEYS.user, user); save(KEYS.sprint, sprint); save(KEYS.logs, []); save(KEYS.history, [])
    onComplete(user, sprint)
  }

  const steps = [
    {
      title: 'PERFIL BIOMÉTRICO', sub: 'Dados para calibração do motor',
      content: (
        <div className="grid grid-cols-2 gap-3">
          <Input label="Idade" type="number" value={form.age} onChange={v => set('age', v)} placeholder="30" min="16" max="80" />
          <Select label="Sexo" value={form.gender} onChange={v => set('gender', v)} options={[{ value: 'male', label: 'Masculino' }, { value: 'female', label: 'Feminino' }]} />
          <Input label="Altura (cm)" type="number" value={form.heightCm} onChange={v => set('heightCm', v)} placeholder="175" />
          <Input label="Peso atual (kg)" type="number" value={form.currentWeight} onChange={v => set('currentWeight', v)} placeholder="80" step="0.1" />
          <Input label="Circunferência abdominal (cm)" type="number" value={form.waistCircumCm} onChange={v => set('waistCircumCm', v)} placeholder="90" />
          <Select label="Nível de atividade" value={form.activityLevel} onChange={v => set('activityLevel', v)} options={[
            { value: '1.2', label: 'Sedentário' }, { value: '1.375', label: 'Leve (1-3x/sem)' },
            { value: '1.55', label: 'Moderado (3-5x/sem)' }, { value: '1.725', label: 'Ativo (6-7x/sem)' },
            { value: '1.9', label: 'Muito ativo' }
          ]} />
        </div>
      )
    },
    {
      title: 'CONFIGURAR SPRINT', sub: 'Defina o objetivo e o prazo',
      content: (
        <div className="grid grid-cols-2 gap-3">
          <Input label="Peso alvo (kg)" type="number" value={form.targetWeight} onChange={v => set('targetWeight', v)} placeholder="75" step="0.1" />
          <div />
          <Input label="Início do sprint" type="date" value={form.startDate} onChange={v => set('startDate', v)} />
          <Input label="Fim do sprint" type="date" value={form.endDate} onChange={v => set('endDate', v)} />
        </div>
      )
    },
    {
      title: 'PARÂMETROS CALCULADOS', sub: 'Revisão antes de iniciar',
      content: (
        <div className="space-y-3">
          {tdee && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <MetricCard label="TDEE estimado" value={tdee} unit="kcal" accent="#3b82f6" />
                <MetricCard label="Limite calórico" value={caloricLimit} unit="kcal" accent="#10b981" />
                <MetricCard label="Meta de proteína" value={proteinGoal} unit="g/dia" accent="#a855f7" />
              </div>
              <div className="glass rounded-lg p-4 space-y-2">
                <p className="text-xs text-gray-400 font-mono">Déficit programado: <span className="text-amber-400">400 kcal/dia</span></p>
                <p className="text-xs text-gray-400 font-mono">Perda estimada: <span className="text-emerald-400">~{((400 * 7) / 7700 * 4).toFixed(1)} kg/mês</span></p>
                <p className="text-xs text-gray-400 font-mono">Proteína: <span className="text-purple-400">2.2g / kg de peso corporal</span></p>
              </div>
            </>
          )}
        </div>
      )
    }
  ]

  const current = steps[step]
  const canNext = step === 0 ? (form.age && form.heightCm && form.currentWeight) : step === 1 ? (form.targetWeight && form.endDate) : true

  return (
    <div className="min-h-screen flex items-center justify-center p-4" style={{ background: 'linear-gradient(135deg, #0a0a0f 0%, #0d0d1a 100%)' }}>
      <div className="w-full max-w-lg animate-slide-in">
        <div className="mb-8 text-center">
          <div className="inline-flex items-center gap-2 mb-3">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center">
              <span className="text-white font-mono font-bold text-sm">M</span>
            </div>
            <span className="font-mono font-bold text-white text-lg tracking-wider">MOTOR METABÓLICO</span>
          </div>
          <p className="text-gray-500 text-sm">GPS Metabólico Adaptativo — Calibração inicial</p>
        </div>

        <div className="flex items-center gap-2 mb-6">
          {steps.map((s, i) => (
            <React.Fragment key={i}>
              <div className={`w-6 h-6 rounded flex items-center justify-center text-xs font-mono font-bold transition-all
                ${i === step ? 'bg-blue-600 text-white' : i < step ? 'bg-emerald-600 text-white' : 'bg-gray-800 text-gray-500'}`}>
                {i < step ? '✓' : i + 1}
              </div>
              {i < steps.length - 1 && <div className={`flex-1 h-px ${i < step ? 'bg-emerald-600' : 'bg-gray-800'}`} />}
            </React.Fragment>
          ))}
        </div>

        <div className="glass-strong rounded-xl p-6">
          <SectionHeader title={current.title} sub={current.sub} />
          {current.content}

          <div className="flex gap-3 mt-6 justify-end">
            {step > 0 && <Btn variant="ghost" onClick={() => setStep(s => s - 1)}>← Voltar</Btn>}
            {step < steps.length - 1
              ? <Btn onClick={() => setStep(s => s + 1)} disabled={!canNext}>Próximo →</Btn>
              : <Btn variant="emerald" onClick={handleComplete}>Iniciar Motor ⚡</Btn>
            }
          </div>
        </div>
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────
// DASHBOARD
// ─────────────────────────────────────────────
function Dashboard({ user, sprint, logs, onNavigate, onReset }) {
  const today = new Date().toISOString().slice(0, 10)
  const todayLog = logs.find(l => l.date === today)
  const adherenceScore = calcAdherenceScore(logs, sprint.caloricLimit)
  const performanceScore = calcPerformanceScore(logs, sprint.caloricLimit, sprint.proteinGoal)
  const engineResult = todayLog
    ? runMetabolicEngine({ caloriesIn: todayLog.caloriesIn, caloricLimit: sprint.caloricLimit, currentWeight: user.currentWeight, adherenceScore, recentLogs: logs.slice(-7), gender: user.gender })
    : { status: STATES.optimal, adjustment: 0, adjustedLimit: sprint.caloricLimit, lissMinutes: 0 }

  const status = todayLog ? engineResult.status : STATES.optimal
  const ss = STATE_STYLES[status]

  const sprintDays = sprint.endDate ? Math.ceil((new Date(sprint.endDate) - new Date(sprint.startDate)) / 86400000) : 30
  const elapsed = Math.ceil((new Date(today) - new Date(sprint.startDate)) / 86400000)
  const sprintProgress = Math.min(100, Math.round((elapsed / sprintDays) * 100))

  const proteinToday = todayLog?.proteinIn || 0
  const caloriesToday = todayLog?.caloriesIn || 0
  const proteinMissing = Math.max(0, sprint.proteinGoal - proteinToday)
  const showProteinWarning = todayLog && proteinToday < sprint.proteinGoal

  const chartData = logs.slice(-14).map(l => ({
    date: l.date.slice(5),
    kcal: l.caloriesIn,
    limite: sprint.caloricLimit,
    proteina: l.proteinIn,
    meta_prot: sprint.proteinGoal,
  }))

  return (
    <div className="space-y-4">
      <div className="glass rounded-xl p-5" style={{ borderColor: ss.border, borderWidth: 1 }}>
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <StateBadge status={status} />
              <span className="text-xs text-gray-500 font-mono">{today}</span>
            </div>
            <h1 className="text-2xl font-mono font-bold text-white">
              {caloriesToday > 0 ? `${caloriesToday.toLocaleString()} kcal` : '— kcal'}
            </h1>
            <p className="text-sm text-gray-400 mt-1">
              Limite: <span className="text-white font-mono">{sprint.caloricLimit.toLocaleString()} kcal</span>
              {engineResult.adjustment > 0 && (
                <span className="ml-2 text-xs" style={{ color: ss.color }}>
                  → amanhã: {Math.round(engineResult.adjustedLimit).toLocaleString()} kcal
                </span>
              )}
            </p>
          </div>
          <div className="text-right">
            <div className="text-3xl font-mono font-bold" style={{ color: ss.color }}>{performanceScore}</div>
            <div className="text-xs text-gray-500 font-mono">PERFORMANCE</div>
          </div>
        </div>

        {caloriesToday > 0 && (
          <div className="mt-3">
            <ProgressBar value={caloriesToday} max={sprint.caloricLimit * 1.4}
              color={caloriesToday > sprint.caloricLimit ? ss.color : '#10b981'} />
          </div>
        )}
      </div>

      {showProteinWarning && (
        <div className="rounded-lg px-4 py-3 flex items-center gap-3 animate-slide-in"
          style={{ background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.25)' }}>
          <span className="text-amber-400 font-mono text-lg">⚠</span>
          <p className="text-sm text-amber-300">
            Risco de oxidação de massa magra. Faltam <strong>{proteinMissing}g</strong> de proteína hoje.
          </p>
        </div>
      )}

      {engineResult.lissMinutes > 0 && (
        <div className="rounded-lg px-4 py-3 flex items-center gap-3"
          style={{ background: 'rgba(168,85,247,0.08)', border: '1px solid rgba(168,85,247,0.25)' }}>
          <span className="text-purple-400 font-mono text-lg">🏃</span>
          <p className="text-sm text-purple-300">
            Trava de segurança ativada. Sugestão: <strong>{engineResult.lissMinutes} min de LISS cardio</strong> para compensar o déficit restante.
          </p>
        </div>
      )}

      <div className="grid grid-cols-4 gap-3">
        <MetricCard label="Proteína" value={proteinToday} unit={`/${sprint.proteinGoal}g`} accent="#a855f7"
          sub={`${Math.round((proteinToday / sprint.proteinGoal) * 100)}%`} />
        <MetricCard label="Aderência" value={`${adherenceScore}%`} accent="#3b82f6" sub="últimos 7 dias" />
        <MetricCard label="Sprint" value={`${sprintProgress}%`} accent="#10b981" sub={`${elapsed}/${sprintDays}d`} />
        <MetricCard label="TDEE base" value={user.baseTDEE} unit="kcal" accent="#6b7280" />
      </div>

      {chartData.length > 0 && (
        <div className="glass rounded-xl p-5">
          <SectionHeader title="HISTÓRICO CALÓRICO" sub="Últimas 14 entradas" />
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={chartData}>
              <defs>
                <linearGradient id="kcalGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
              <XAxis dataKey="date" tick={{ fill: '#6b7280', fontSize: 11, fontFamily: 'Space Mono' }} />
              <YAxis tick={{ fill: '#6b7280', fontSize: 11, fontFamily: 'Space Mono' }} />
              <Tooltip contentStyle={{ background: '#111', border: '1px solid #333', borderRadius: 8, fontFamily: 'Space Mono', fontSize: 12 }} />
              <ReferenceLine y={sprint.caloricLimit} stroke="#10b981" strokeDasharray="4 4" strokeOpacity={0.6} />
              <Area type="monotone" dataKey="kcal" stroke="#3b82f6" fill="url(#kcalGrad)" strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      {chartData.length > 0 && (
        <div className="glass rounded-xl p-5">
          <SectionHeader title="ADERÊNCIA PROTEICA" sub="g/dia vs meta" />
          <ResponsiveContainer width="100%" height={150}>
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
              <XAxis dataKey="date" tick={{ fill: '#6b7280', fontSize: 11, fontFamily: 'Space Mono' }} />
              <YAxis tick={{ fill: '#6b7280', fontSize: 11, fontFamily: 'Space Mono' }} />
              <Tooltip contentStyle={{ background: '#111', border: '1px solid #333', borderRadius: 8, fontFamily: 'Space Mono', fontSize: 12 }} />
              <ReferenceLine y={sprint.proteinGoal} stroke="#a855f7" strokeDasharray="4 4" strokeOpacity={0.6} />
              <Bar dataKey="proteina" fill="#a855f7" fillOpacity={0.7} radius={[2, 2, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <div className="flex gap-3">
        <Btn variant="emerald" onClick={() => onNavigate('log')} className="flex-1">+ Registrar Refeição</Btn>
        <Btn variant="ghost" onClick={() => onNavigate('history')} className="flex-1">Histórico</Btn>
        <Btn variant="ghost" onClick={() => onNavigate('settings')}>⚙</Btn>
      </div>

      {engineResult.triggerRecovery && (
        <div className="rounded-xl p-5 animate-slide-in" style={{ background: 'rgba(168,85,247,0.1)', border: '1px solid rgba(168,85,247,0.4)' }}>
          <div className="flex items-center gap-2 mb-2">
            <span className="w-2 h-2 rounded-full bg-purple-500 animate-pulse-glow" />
            <span className="text-purple-400 font-mono font-bold text-sm tracking-widest">RECOVERY MODE ATIVADO</span>
          </div>
          <p className="text-sm text-gray-300">
            Desvio superior a 40% do limite diário detectado. O motor redistribuiu o excesso em{' '}
            <strong className="text-purple-300">{engineResult.redistributionDays} dias</strong>.
            Sem punição — apenas recálculo de rota.
          </p>
          <div className="mt-3 flex items-center justify-between text-xs font-mono text-gray-500">
            <span>Ajuste diário: <span className="text-purple-300">-{Math.round(engineResult.adjustment)} kcal</span></span>
            <span>Novo limite amanhã: <span className="text-purple-300">{Math.round(engineResult.adjustedLimit)} kcal</span></span>
          </div>
        </div>
      )}
    </div>
  )
}

// ─────────────────────────────────────────────
// LOG REFEIÇÃO
// ─────────────────────────────────────────────
function MealLog({ sprint, logs, onSave, onBack }) {
  const [manual, setManual] = useState({ calories: '', protein: '', carbs: '', fat: '' })
  const [vision, setVision] = useState(null)
  const [visionLoading, setVisionLoading] = useState(false)
  const [visionError, setVisionError] = useState('')
  const [activeTab, setActiveTab] = useState('manual')
  const [previewUrl, setPreviewUrl] = useState(null)
  const fileRef = useRef()

  const today = new Date().toISOString().slice(0, 10)
  const existingLog = logs.find(l => l.date === today)

  const handleVisionUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setPreviewUrl(URL.createObjectURL(file))
    setVisionLoading(true)
    setVisionError('')
    setVision(null)
    try {
      const base64 = await new Promise((res, rej) => {
        const r = new FileReader()
        r.onload = () => res(r.result.split(',')[1])
        r.onerror = rej
        r.readAsDataURL(file)
      })
      const mediaType = file.type || 'image/jpeg'
      const result = await analyzeMealImage(base64, mediaType)
      setVision(result)
      setManual({ calories: result.calories, protein: result.protein, carbs: result.carbs, fat: result.fat })
    } catch (err) {
      setVisionError('Falha na análise. Verifique a conexão ou use entrada manual.')
    } finally {
      setVisionLoading(false)
    }
  }

  const handleSave = () => {
    const kcal = +(manual.calories || 0)
    const prot = +(manual.protein || 0)
    const carbs = +(manual.carbs || 0)
    const fat = +(manual.fat || 0)
    const adherenceScore = calcAdherenceScore(logs, sprint.caloricLimit)

    const engineResult = runMetabolicEngine({
      caloriesIn: (existingLog?.caloriesIn || 0) + kcal,
      caloricLimit: sprint.caloricLimit, currentWeight: 75,
      adherenceScore, recentLogs: logs.slice(-7), gender: 'male'
    })

    const newLog = {
      date: today,
      caloriesIn: (existingLog?.caloriesIn || 0) + kcal,
      proteinIn: (existingLog?.proteinIn || 0) + prot,
      carbsIn: (existingLog?.carbsIn || 0) + carbs,
      fatIn: (existingLog?.fatIn || 0) + fat,
      mealsCount: (existingLog?.mealsCount || 0) + 1,
      alcoholCalories: 0,
      adherenceScore,
      status: engineResult.status,
    }

    const updatedLogs = existingLog
      ? logs.map(l => l.date === today ? newLog : l)
      : [...logs, newLog]

    onSave(updatedLogs)
  }

  return (
    <div className="space-y-4 animate-slide-in">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="text-gray-500 hover:text-white transition-colors text-lg">←</button>
        <SectionHeader title="REGISTRAR REFEIÇÃO" sub={`Adicionando ao log de ${today}`} />
      </div>

      <div className="flex gap-1 glass rounded-lg p-1">
        {['manual', 'vision'].map(t => (
          <button key={t} onClick={() => setActiveTab(t)}
            className={`flex-1 py-2 rounded text-xs font-mono font-bold tracking-wider transition-all
              ${activeTab === t ? 'bg-blue-600 text-white' : 'text-gray-500 hover:text-white'}`}>
            {t === 'manual' ? 'ENTRADA MANUAL' : '📷 VISION AI'}
          </button>
        ))}
      </div>

      {activeTab === 'vision' && (
        <div className="glass rounded-xl p-5 space-y-3">
          <p className="text-sm text-gray-400">Tire ou envie uma foto da refeição. O motor estimará os macros automaticamente.</p>
          <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={handleVisionUpload} className="hidden" />

          {previewUrl && (
            <img src={previewUrl} alt="preview" className="w-full rounded-lg object-cover" style={{ maxHeight: 220 }} />
          )}

          <Btn onClick={() => fileRef.current?.click()} disabled={visionLoading} className="w-full">
            {visionLoading ? '⟳ Analisando imagem...' : previewUrl ? '↺ Trocar foto' : '📷 Enviar foto da refeição'}
          </Btn>

          {visionError && <p className="text-xs text-amber-400 font-mono">{visionError}</p>}

          {vision && (
            <div className="rounded-lg p-4 space-y-2" style={{ background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.2)' }}>
              <div className="flex items-center justify-between">
                <span className="text-xs text-blue-400 font-mono font-bold">ANÁLISE VISION</span>
                <span className="text-xs font-mono" style={{ color: vision.confidence > 80 ? '#10b981' : vision.confidence > 50 ? '#f59e0b' : '#3b82f6' }}>
                  Confiança: {vision.confidence}%
                </span>
              </div>
              <p className="text-sm text-gray-300 italic">{vision.description}</p>
              {vision.portionNote && <p className="text-xs text-gray-500">{vision.portionNote}</p>}
              <div className="grid grid-cols-4 gap-2 mt-2">
                {[['Kcal', vision.calories, '#3b82f6'], ['Prot', `${vision.protein}g`, '#a855f7'], ['Carbs', `${vision.carbs}g`, '#f59e0b'], ['Gordura', `${vision.fat}g`, '#10b981']].map(([l, v, c]) => (
                  <div key={l} className="text-center">
                    <div className="font-mono font-bold text-sm" style={{ color: c }}>{v}</div>
                    <div className="text-xs text-gray-500">{l}</div>
                  </div>
                ))}
              </div>
              <p className="text-xs text-gray-500 mt-1">Valores copiados abaixo. Ajuste se necessário.</p>
            </div>
          )}
        </div>
      )}

      <div className="glass rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Input label="Calorias (kcal)" type="number" value={manual.calories} onChange={v => setManual(f => ({ ...f, calories: v }))} placeholder="500" />
          <Input label="Proteína (g)" type="number" value={manual.protein} onChange={v => setManual(f => ({ ...f, protein: v }))} placeholder="40" />
          <Input label="Carboidratos (g)" type="number" value={manual.carbs} onChange={v => setManual(f => ({ ...f, carbs: v }))} placeholder="60" />
          <Input label="Gordura (g)" type="number" value={manual.fat} onChange={v => setManual(f => ({ ...f, fat: v }))} placeholder="15" />
        </div>

        {existingLog && (
          <div className="rounded-lg px-3 py-2 text-xs text-gray-400 font-mono" style={{ background: 'rgba(255,255,255,0.04)' }}>
            Hoje já registrado: <span className="text-white">{existingLog.caloriesIn} kcal / {existingLog.proteinIn}g prot</span> — os novos valores serão somados.
          </div>
        )}

        <Btn variant="emerald" onClick={handleSave} className="w-full" disabled={!manual.calories}>
          Salvar no Motor
        </Btn>
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────
// HISTÓRICO
// ─────────────────────────────────────────────
function History({ logs, sprint, onBack }) {
  const sorted = [...logs].sort((a, b) => b.date.localeCompare(a.date))

  return (
    <div className="space-y-4 animate-slide-in">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="text-gray-500 hover:text-white transition-colors text-lg">←</button>
        <SectionHeader title="HISTÓRICO DE LOGS" sub={`${logs.length} entradas registradas`} />
      </div>

      {sorted.length === 0 && (
        <div className="glass rounded-xl p-8 text-center">
          <p className="text-gray-500 font-mono text-sm">Nenhum dado registrado ainda.</p>
        </div>
      )}

      <div className="space-y-2">
        {sorted.map(log => {
          const ss = STATE_STYLES[log.status] || STATE_STYLES.optimal
          const pctKcal = Math.round((log.caloriesIn / sprint.caloricLimit) * 100)
          const pctProt = Math.round((log.proteinIn / sprint.proteinGoal) * 100)
          return (
            <div key={log.date} className="glass rounded-lg p-4" style={{ borderColor: ss.border }}>
              <div className="flex items-center justify-between mb-2">
                <span className="font-mono text-sm text-white">{log.date}</span>
                <StateBadge status={log.status || STATES.optimal} />
              </div>
              <div className="grid grid-cols-4 gap-3 text-center">
                <div>
                  <div className="font-mono font-bold text-sm" style={{ color: ss.color }}>{log.caloriesIn}</div>
                  <div className="text-xs text-gray-500">kcal ({pctKcal}%)</div>
                </div>
                <div>
                  <div className="font-mono font-bold text-sm text-purple-400">{log.proteinIn}g</div>
                  <div className="text-xs text-gray-500">prot ({pctProt}%)</div>
                </div>
                <div>
                  <div className="font-mono font-bold text-sm text-amber-400">{log.carbsIn}g</div>
                  <div className="text-xs text-gray-500">carbs</div>
                </div>
                <div>
                  <div className="font-mono font-bold text-sm text-blue-400">{log.fatIn}g</div>
                  <div className="text-xs text-gray-500">gordura</div>
                </div>
              </div>
              <div className="mt-2">
                <ProgressBar value={log.caloriesIn} max={sprint.caloricLimit * 1.5} color={ss.color} height={3} />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────
// SETTINGS
// ─────────────────────────────────────────────
function Settings({ user, sprint, onBack, onReset, onUpdate }) {
  const [weight, setWeight] = useState(user.currentWeight)

  const handleWeightUpdate = () => {
    const newUser = { ...user, currentWeight: +weight }
    const newTDEE = calcTDEE(+weight, user.heightCm, user.age, user.gender)
    newUser.baseTDEE = newTDEE
    onUpdate(newUser)
  }

  return (
    <div className="space-y-4 animate-slide-in">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="text-gray-500 hover:text-white transition-colors text-lg">←</button>
        <SectionHeader title="CONFIGURAÇÕES" sub="Parâmetros do motor" />
      </div>

      <div className="glass rounded-xl p-5 space-y-4">
        <p className="text-xs text-gray-400 font-mono uppercase tracking-wider">Atualizar Peso Atual</p>
        <div className="flex gap-3">
          <Input label="Peso (kg)" type="number" value={weight} onChange={setWeight} step="0.1" />
          <div className="flex items-end">
            <Btn variant="emerald" onClick={handleWeightUpdate}>Atualizar TDEE</Btn>
          </div>
        </div>
      </div>

      <div className="glass rounded-xl p-5 space-y-3">
        <p className="text-xs text-gray-400 font-mono uppercase tracking-wider">Sprint Atual</p>
        <div className="grid grid-cols-2 gap-3 text-sm font-mono">
          {[
            ['Limite calórico', `${sprint.caloricLimit} kcal`],
            ['Meta proteína', `${sprint.proteinGoal}g/dia`],
            ['Peso alvo', `${sprint.targetWeight} kg`],
            ['Término', sprint.endDate],
          ].map(([l, v]) => (
            <div key={l}>
              <div className="text-gray-500 text-xs">{l}</div>
              <div className="text-white">{v}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="glass rounded-xl p-5">
        <p className="text-xs text-gray-500 font-mono mb-3">Dados do Usuário</p>
        <div className="grid grid-cols-3 gap-3 text-sm font-mono">
          {[
            ['Idade', `${user.age} anos`],
            ['Sexo', user.gender === 'male' ? 'Masculino' : 'Feminino'],
            ['Altura', `${user.heightCm} cm`],
            ['Peso', `${user.currentWeight} kg`],
            ['TDEE', `${user.baseTDEE} kcal`],
            ['Cintura', `${user.waistCircumCm} cm`],
          ].map(([l, v]) => (
            <div key={l}>
              <div className="text-gray-500 text-xs">{l}</div>
              <div className="text-white">{v}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="glass rounded-xl p-5">
        <p className="text-xs text-gray-500 font-mono mb-3">Zona de Perigo</p>
        <Btn variant="ghost" onClick={onReset} className="w-full border-amber-800 text-amber-500 hover:border-amber-600">
          Resetar Motor (apagar todos os dados)
        </Btn>
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────
// NAV
// ─────────────────────────────────────────────
function Nav({ page, onNavigate }) {
  const items = [
    { id: 'dashboard', icon: '◈', label: 'Dashboard' },
    { id: 'log', icon: '+', label: 'Log' },
    { id: 'history', icon: '≡', label: 'Histórico' },
    { id: 'settings', icon: '⚙', label: 'Config' },
  ]
  return (
    <nav className="fixed bottom-0 left-0 right-0 z-50" style={{ background: 'rgba(10,10,15,0.95)', backdropFilter: 'blur(12px)', borderTop: '1px solid rgba(255,255,255,0.07)' }}>
      <div className="max-w-lg mx-auto flex">
        {items.map(item => (
          <button key={item.id} onClick={() => onNavigate(item.id)}
            className={`flex-1 flex flex-col items-center py-3 gap-0.5 transition-all
              ${page === item.id ? 'text-blue-400' : 'text-gray-600 hover:text-gray-400'}`}>
            <span className="font-mono text-lg leading-none">{item.icon}</span>
            <span className="text-xs font-mono tracking-wider">{item.label}</span>
          </button>
        ))}
      </div>
    </nav>
  )
}

// ─────────────────────────────────────────────
// APP ROOT
// ─────────────────────────────────────────────
export default function App() {
  const [user, setUser] = useState(() => load(KEYS.user))
  const [sprint, setSprint] = useState(() => load(KEYS.sprint))
  const [logs, setLogs] = useState(() => load(KEYS.logs) || [])
  const [page, setPage] = useState('dashboard')

  const handleSetupComplete = useCallback((u, s) => {
    setUser(u); setSprint(s); setLogs([])
  }, [])

  const handleSaveLogs = useCallback((updatedLogs) => {
    setLogs(updatedLogs)
    save(KEYS.logs, updatedLogs)
    setPage('dashboard')
  }, [])

  const handleUpdateUser = useCallback((newUser) => {
    setUser(newUser)
    save(KEYS.user, newUser)
  }, [])

  const handleReset = useCallback(() => {
    if (!window.confirm('Apagar todos os dados do Motor Metabólico?')) return
    Object.values(KEYS).forEach(k => localStorage.removeItem(k))
    setUser(null); setSprint(null); setLogs([])
  }, [])

  if (!user || !sprint) return <SetupWizard onComplete={handleSetupComplete} />

  return (
    <div className="min-h-screen" style={{ background: 'linear-gradient(160deg, #0a0a0f 0%, #0c0c18 100%)' }}>
      <header className="sticky top-0 z-40 px-4 py-3 flex items-center justify-between"
        style={{ background: 'rgba(10,10,15,0.9)', backdropFilter: 'blur(12px)', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded bg-blue-600 flex items-center justify-center">
            <span className="text-white font-mono font-bold text-xs">M</span>
          </div>
          <span className="font-mono font-bold text-white text-sm tracking-widest">MOTOR METABÓLICO</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-600 font-mono">{user.currentWeight}kg</span>
          <span className="w-1 h-1 rounded-full bg-blue-500 animate-pulse-glow" />
        </div>
      </header>

      <main className="max-w-lg mx-auto px-4 pt-4 pb-24">
        {page === 'dashboard' && (
          <Dashboard user={user} sprint={sprint} logs={logs} onNavigate={setPage} onReset={handleReset} />
        )}
        {page === 'log' && (
          <MealLog sprint={sprint} logs={logs} onSave={handleSaveLogs} onBack={() => setPage('dashboard')} />
        )}
        {page === 'history' && (
          <History logs={logs} sprint={sprint} onBack={() => setPage('dashboard')} />
        )}
        {page === 'settings' && (
          <Settings user={user} sprint={sprint} onBack={() => setPage('dashboard')} onReset={handleReset} onUpdate={handleUpdateUser} />
        )}
      </main>

      <Nav page={page} onNavigate={setPage} />
    </div>
  )
}
