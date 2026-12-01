// admin-api/src/services/mercadoPagoPedidos.js
// Registra/atualiza o pedido no painel a partir do PAGAMENTO no Mercado Pago, sem depender
// de o cliente voltar para o site. Usado pelo webhook e pela sincronização manual.

const axios = require('axios');
const Order = require('../models/Order');
const Product = require('../models/Product');
const emailService = require('./emailService');
const superFrete = require('./superFrete');

const MP_API = 'https://api.mercadopago.com';

function token() {
  const t = (process.env.MERCADO_PAGO_ACCESS_TOKEN || '').trim();
  if (!t) throw new Error('MERCADO_PAGO_ACCESS_TOKEN não configurado na admin-api');
  return t;
}

// status do Mercado Pago -> campos do pedido
const STATUS = {
  approved:     { paymentStatus: 'approved',   status: 'approved' },
  authorized:   { paymentStatus: 'processing', status: 'pending' },
  in_process:   { paymentStatus: 'processing', status: 'pending' },
  in_mediation: { paymentStatus: 'processing', status: 'pending' },
  pending:      { paymentStatus: 'pending',    status: 'pending' },
  rejected:     { paymentStatus: 'rejected',   status: 'pending' },
  cancelled:    { paymentStatus: 'rejected',   status: 'cancelled' },
  refunded:     { paymentStatus: 'refunded',   status: 'refunded' },
  charged_back: { paymentStatus: 'refunded',   status: 'refunded' }
};

const METODO = {
  credit_card: 'credit_card',
  debit_card: 'debit_card',
  prepaid_card: 'debit_card',
  ticket: 'boleto',
  bank_transfer: 'pix'
};

async function buscarPagamento(paymentId) {
  const r = await axios.get(`${MP_API}/v1/payments/${paymentId}`, {
    headers: { Authorization: `Bearer ${token()}` },
    timeout: 15000
  });
  return r.data;
}

// Monta um pedido mínimo a partir do pagamento (quando o site não chegou a enviar o pedido)
function pedidoDoPagamento(p) {
  const meta = p.metadata || {};
  const itensMeta = Array.isArray(meta.items) ? meta.items : [];
  const itensMP = p.additional_info?.items || [];
  const itens = (itensMeta.length ? itensMeta : itensMP).map(i => ({
    productId: i.product_id || i.productId || undefined,
    variantId: i.variant_id || i.variantId || undefined,
    productName: i.name || i.title || 'Produto',
    variantName: i.variant_name || undefined,
    price: Number(i.price ?? i.unit_price ?? 0),
    finalPrice: Number(i.price ?? i.unit_price ?? 0),
    quantity: Number(i.quantity || 1)
  }));
  const total = Number(p.transaction_amount || meta.total || 0);
  const frete = Number(meta.delivery_fee || 0);
  return {
    orderId: String(p.external_reference || `MP-${p.id}`),
    externalReference: p.external_reference || `MP-${p.id}`,
    customer: {
      name: meta.customer_name || [p.payer?.first_name, p.payer?.last_name].filter(Boolean).join(' ') || 'Cliente',
      email: meta.customer_email || p.payer?.email || 'sem-email@mercadopago',
      phone: meta.customer_phone || undefined,
      cpf: meta.customer_cpf || p.payer?.identification?.number || undefined
    },
    shippingAddress: superFrete.normalizarEndereco(meta.shipping_address),
    items: itens,
    subtotal: Number(meta.subtotal || (total - frete)),
    shipping: frete,
    total,
    shipping_method: meta.delivery_method || undefined,
    ...dadosDeEnvio(meta),
    source: 'mercadopago',
    notes: 'Pedido criado pelo aviso do Mercado Pago (o site não enviou o pedido).'
  };
}

// Dados do frete escolhido que o site manda na metadata do pagamento
function dadosDeEnvio(meta) {
  const pk = meta.shipping_package || {};
  const d = {
    shipping_service_id: Number(meta.shipping_service_id) || undefined,
    shipping_service_name: meta.shipping_service_name || undefined,
    shipping_package: (pk.weight || pk.height) ? {
      height: Number(pk.height) || undefined, width: Number(pk.width) || undefined,
      length: Number(pk.length) || undefined, weight: Number(pk.weight) || undefined
    } : undefined
  };
  Object.keys(d).forEach(k => d[k] === undefined && delete d[k]);
  return d;
}

// Pedido enviado pelo site pode chegar sem endereço/serviço/CPF: completa com o que veio no pagamento
function completarComPagamento(order, p) {
  const meta = p.metadata || {};
  if (!order.shippingAddress?.zipCode) {
    const end = superFrete.normalizarEndereco(meta.shipping_address);
    if (end) order.shippingAddress = end;
  }
  const envio = dadosDeEnvio(meta);
  for (const k of Object.keys(envio)) {
    const atual = order[k];
    if (atual == null || (k === 'shipping_package' && !atual.weight && !atual.height)) order[k] = envio[k];
  }
  if (!order.shipping_method && meta.delivery_method) order.shipping_method = meta.delivery_method;
  if (!order.shipping && meta.delivery_fee) order.shipping = Number(meta.delivery_fee) || 0;
  order.customer = order.customer || {};
  if (!order.customer.cpf && !order.customer.document) {
    order.customer.cpf = meta.customer_cpf || p.payer?.identification?.number || undefined;
  }
  if (!order.customer.phone && meta.customer_phone) order.customer.phone = meta.customer_phone;
}

// A conta do Mercado Pago recebe também pagamentos que não são da loja (Pix avulso,
// Mercado Livre...). Só vira pedido o pagamento criado pelo checkout do site.
function ehPagamentoDaLoja(p) {
  const meta = p.metadata || {};
  if (meta.total != null || Array.isArray(meta.items) || meta.delivery_fee != null) return true;
  const ref = String(p.external_reference || '');
  // o site usa UUID ou "order-<timestamp>" como id do pedido; Mercado Livre usa só números
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref) || /^order-/i.test(ref);
}

/**
 * Processa um pagamento do Mercado Pago: acha (ou cria) o pedido pelo external_reference,
 * atualiza o status e, na primeira vez que fica aprovado, baixa o estoque e manda os e-mails.
 * Pode ser chamado várias vezes para o mesmo pagamento sem duplicar nada.
 */
async function processarPagamento(paymentId) {
  const p = await buscarPagamento(paymentId);
  const ref = p.external_reference || `MP-${p.id}`;

  let order = await Order.findOne({ $or: [{ externalReference: ref }, { 'payment.mpPaymentId': String(p.id) }] });
  if (!order && !ehPagamentoDaLoja(p)) {
    return { order: null, status: p.status, ignorado: true };
  }
  if (!order) {
    order = new Order(pedidoDoPagamento(p));
  } else {
    completarComPagamento(order, p);
  }

  const mapa = STATUS[p.status] || { paymentStatus: 'pending', status: 'pending' };
  const jaAprovado = order.paymentStatus === 'approved';

  order.paymentStatus = mapa.paymentStatus;
  if (!(jaAprovado && mapa.status === 'pending')) order.status = mapa.status; // não "desaprova"
  order.payment = order.payment || {};
  order.payment.mpPaymentId = String(p.id);
  order.payment.method = METODO[p.payment_type_id] || order.payment.method;
  order.payment.installments = p.installments || order.payment.installments || 1;
  order.mpStatus = p.status;
  order.mpStatusDetail = p.status_detail;

  let aprovouAgora = false;
  if (p.status === 'approved' && !order.stockDecremented) {
    order.approvedAt = order.approvedAt || new Date(p.date_approved || Date.now());
    for (const item of order.items || []) {
      if (!item.productId || !item.variantId) continue;
      try {
        await Product.updateOne(
          { _id: item.productId, 'variants.id': item.variantId },
          { $inc: { 'variants.$.stock': -(item.quantity || 1) } }
        );
      } catch (e) {
        console.error('Estoque não baixado para', item.productId, item.variantId, e.message);
      }
    }
    order.stockDecremented = true;
    aprovouAgora = true;
  }

  // Entrega pelos Correios: cria a etiqueta na SuperFrete uma vez, quando o pagamento é aprovado.
  // Se falhar (endereço incompleto, remetente não configurado...), o pedido é salvo do mesmo jeito
  // com o motivo em shipping_error, e dá para tentar de novo pelo painel.
  if (p.status === 'approved' && !order.shipping_id && superFrete.ehEntregaCorreios(order)) {
    try {
      await superFrete.criarEnvio(order);
    } catch (e) {
      order.shipping_error = e.message;
      console.error(`Etiqueta SuperFrete não criada para ${ref}:`, e.message);
    }
  }

  await order.save();

  if (aprovouAgora && !order.emailsSent) {
    try {
      await emailService.sendSaleNotificationToAdmin(order);
      await emailService.sendOrderConfirmationToCustomer(order);
      order.emailsSent = true;
      await order.save();
    } catch (e) {
      console.error('E-mail do pedido não enviado (o pedido foi registrado):', e.message);
    }
  }

  return { order, status: p.status, aprovouAgora };
}

// Busca os pagamentos dos últimos N dias no Mercado Pago e processa cada um
async function sincronizar(dias = 7) {
  const resultados = [];
  const info = { tipo_token: token().split('-')[0], total_no_mercado_pago: 0 };
  let offset = 0;
  for (;;) {
    const r = await axios.get(`${MP_API}/v1/payments/search`, {
      headers: { Authorization: `Bearer ${token()}` },
      // formato de data aceito pela busca do Mercado Pago
      params: { sort: 'date_created', criteria: 'desc', range: 'date_created',
                begin_date: `NOW-${dias}DAYS`, end_date: 'NOW', limit: 50, offset },
      timeout: 20000
    });
    const lista = r.data?.results || [];
    info.total_no_mercado_pago = r.data?.paging?.total ?? info.total_no_mercado_pago;
    for (const p of lista) {
      try {
        const { order, status, ignorado } = await processarPagamento(p.id);
        if (ignorado) {
          resultados.push({ payment_id: p.id, status, valor: p.transaction_amount, data: p.date_created,
                            ignorado: 'não é pagamento do site' });
          continue;
        }
        resultados.push({ payment_id: p.id, status, valor: p.transaction_amount, data: p.date_created,
                          pedido: order.externalReference, total: order.total,
                          etiqueta: order.shipping_id || null, erro_etiqueta: order.shipping_error || null });
      } catch (e) {
        resultados.push({ payment_id: p.id, status: p.status, valor: p.transaction_amount, erro: e.message });
      }
    }
    offset += lista.length;
    if (!lista.length || offset >= (r.data?.paging?.total || 0)) break;
  }
  return { info, resultados };
}

module.exports = { processarPagamento, sincronizar };
