// admin-api/src/webhook/mercadoPagoWebhook.js
// Recebe o aviso do Mercado Pago. O aviso só traz o id do pagamento: os dados de verdade
// (status, valor, external_reference) são buscados na API do Mercado Pago com o token da loja,
// então um aviso falso não consegue aprovar pedido.

const { processarPagamento } = require('../services/mercadoPagoPedidos');

async function mercadoPagoWebhook(req, res) {
  try {
    // formato novo: body { type: 'payment', data: { id } } ou query ?type=payment&data.id=...
    // formato antigo (IPN): query ?topic=payment&id=...
    const tipo = req.body?.type || req.query.type || req.query.topic || req.body?.topic;
    const id = req.body?.data?.id || req.query['data.id'] || req.query.id || req.body?.resource?.toString().split('/').pop();

    if (tipo !== 'payment' || !id) {
      // merchant_order e outros tipos: só confirma o recebimento
      return res.status(200).json({ ok: true, ignorado: tipo || 'sem tipo' });
    }

    const { order, status, ignorado } = await processarPagamento(id);
    if (ignorado) return res.status(200).json({ ok: true, ignorado: 'pagamento não é do site' });
    console.log(`🔔 MP pagamento ${id}: ${status} -> pedido ${order.externalReference}`);
    return res.status(200).json({ ok: true, pedido: order.externalReference, status });
  } catch (error) {
    // 500 faz o Mercado Pago tentar de novo mais tarde
    console.error('❌ Erro no webhook MP:', error.response?.status, error.response?.data || error.message);
    return res.status(500).json({ error: error.message });
  }
}

module.exports = mercadoPagoWebhook;
