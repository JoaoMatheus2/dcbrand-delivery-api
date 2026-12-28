// admin-api/src/services/mercadoPagoPedidos.js
// Registra/atualiza o pedido no painel a partir do PAGAMENTO no Mercado Pago, sem depender
// de o cliente voltar para o site. Usado pelo webhook e pela sincronização manual.

const axios = require('axios');
const Order = require('../models/Order');
const Product = require('../models/Product');
const emailService = require('./emailService');
const superFrete = require('./superFrete');
const { normalizarItens, apenasProdutos, itensCompletos, repararItens, resumoItens } =
  require('./itensPedido');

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

// Itens que vieram junto do pagamento: metadata do checkout (com variação) ou
// additional_info do Mercado Pago (título já traz produto + variação; frete/taxa
// vêm como item e são descartados aqui).
function itensDoPagamento(p) {
  const meta = p.metadata || {};
  const daMeta = apenasProdutos(normalizarItens(meta.items));
  if (itensCompletos(daMeta)) return daMeta;
  const doMP = apenasProdutos(normalizarItens(p.additional_info?.items));
  return itensCompletos(doMP) ? doMP : (daMeta.length ? daMeta : doMP);
}

// Última fonte dos itens: a merchant_order guarda os itens da preferência,
// mesmo quando o pagamento não traz additional_info nem metadata completa.
async function itensDaMerchantOrder(p) {
  const id = p.order?.id;
  if (!id) return [];
  try {
    const r = await axios.get(`${MP_API}/merchant_orders/${id}`, {
      headers: { Authorization: `Bearer ${token()}` },
      timeout: 15000
    });
    return apenasProdutos(normalizarItens(r.data?.items));
  } catch (e) {
    console.error('Itens da merchant_order não buscados:', e.response?.status || e.message);
    return [];
  }
}

// Monta um pedido mínimo a partir do pagamento (quando o site não chegou a enviar o pedido)
function pedidoDoPagamento(p, itens) {
  const meta = p.metadata || {};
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

// Pedido enviado pelo site pode chegar sem endereço/serviço/CPF — e, o principal,
// sem o nome dos produtos: completa/repara com o que veio no pagamento.
// Devolve true se os itens mudaram (para reenviar o aviso corrigido à loja).
function completarComPagamento(order, p, itensFonte) {
  const meta = p.metadata || {};
  const atuais = (order.items || []).map(i => i.toObject?.() || i);
  const { itens, mudou } = repararItens(atuais, itensFonte || itensDoPagamento(p));
  if (mudou) {
    order.items = itens;
    console.log(`Pedido ${order.externalReference}: itens completados pelo Mercado Pago — ${resumoItens(itens)}`);
  }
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
  return mudou;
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

  // O que foi comprado: metadata/additional_info do pagamento e, se ainda faltar
  // nome de produto, os itens da merchant_order (preferência).
  let itensFonte = itensDoPagamento(p);
  const itensAtuais = order ? (order.items || []).map(i => i.toObject?.() || i) : [];
  if (!itensCompletos(itensFonte) && !itensCompletos(itensAtuais)) {
    const daMerchantOrder = await itensDaMerchantOrder(p);
    if (itensCompletos(daMerchantOrder)) itensFonte = daMerchantOrder;
  }

  let itensReparados = false;
  if (!order) {
    order = new Order(pedidoDoPagamento(p, itensFonte));
  } else {
    itensReparados = completarComPagamento(order, p, itensFonte);
  }
  if (!itensCompletos((order.items || []).map(i => i.toObject?.() || i))) {
    console.warn(`Pedido ${ref}: pagamento aprovado sem nome de produto nos itens ` +
      '(o checkout enviou item genérico?). A loja não vai saber o que separar.');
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

  // Aviso à loja (com os itens) + confirmação ao cliente. Só marca como enviado se
  // o envio realmente saiu: se o e-mail falhar, a próxima sincronização tenta de novo
  // em vez de a loja ficar sem saber da venda.
  const aprovado = p.status === 'approved' || order.paymentStatus === 'approved';
  if (aprovado && !order.emailsSent) {
    try {
      await emailService.sendSaleNotificationToAdmin(order);
      await emailService.sendOrderConfirmationToCustomer(order);
      order.emailsSent = true;
      await order.save();
    } catch (e) {
      console.error('E-mail do pedido não enviado (o pedido foi registrado; ' +
        'será tentado de novo na sincronização):', e.message);
    }
  } else if (aprovado && itensReparados && !order.correctedItemsEmailSent) {
    // O aviso original saiu sem os itens; agora que eles foram recuperados do
    // Mercado Pago, manda o aviso corrigido uma única vez.
    try {
      await emailService.sendSaleNotificationToAdmin(order, { corrigido: true });
      order.correctedItemsEmailSent = true;
      await order.save();
    } catch (e) {
      console.error('E-mail corrigido do pedido não enviado:', e.message);
    }
  }

  return { order, status: p.status, aprovouAgora, itensReparados };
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
                          itens: resumoItens((order.items || []).map(i => i.toObject?.() || i)) || null,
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
