export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end()
  const { base64Image, mediaType } = req.body
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 500,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Image } },
        { type: 'text', text: 'Você é nutricionista especializado em análise de refeições por imagem. Estime com precisão: calorias totais, proteína (g), carboidratos (g), gordura (g). Responda SOMENTE em JSON válido sem markdown: {"calories":0,"protein":0,"carbs":0,"fat":0,"confidence":0,"description":"","portionNote":""}' }
      ]}]
    })
  })
  const data = await response.json()
  const text = data.content?.[0]?.text || '{}'
  try { res.status(200).json(JSON.parse(text)) }
  catch { res.status(500).json({ error: 'Parse error' }) }
}