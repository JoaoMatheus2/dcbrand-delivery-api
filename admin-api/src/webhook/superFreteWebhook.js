// admin-api/src/webhook/superFreteWebhook.js
// Recebe os avisos da SuperFrete (etiqueta paga, gerada, postada, entregue, cancelada e rastreio)
// e atualiza o pedido. A assinatura X-ME-Signature é conferida com SUPERFRETE_WEBHOOK_SECRET.

const Order = require('../models/Order');
const { aplicarStatusEnvio, assinaturaValida, registrarEvento } = require('../services/superFrete');

async function superFreteWebhook(req, res) {
  if (!assinaturaValida(req.rawBody, req.headers['x-me-signature'])) {
    console.warn('SuperFrete webhook: assinatura inválida ou SUPERFRETE_WEBHOOK_SECRET não configurado');
    return res.status(401).json({ error: 'assinatura inválida' });
  }
  try {
    const { event, data = {} } = req.body || {};
    const idEtiqueta = data.order_id || data.id;
    if (!idEtiqueta) return res.status(200).json({ ok: true, ignorado: 'sem id' });

    const order = await Order.findOne({ shipping_id: String(idEtiqueta) });
    if (!order) return res.status(200).json({ ok: true, ignorado: 'etiqueta sem pedido no painel' });

    if (event === 'tracking.updated') {
      if (data.code) order.shipping_tracking = data.code;
      if (data.status) {
        order.shipping_last_event = String(data.status);
        registrarEvento(order, 'rastreio', String(data.status), data.date || data.created_at || data.updated_at);
      }
    } else {
      aplicarStatusEnvio(order, data);
    }
    await order.save();
    console.log(`📦 SuperFrete ${event} ${idEtiqueta} -> pedido ${order.externalReference}: ${order.shipping_status}`);
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('Erro no webhook SuperFrete:', e.message);
    return res.status(500).json({ error: e.message });
  }
}

module.exports = superFreteWebhook;
