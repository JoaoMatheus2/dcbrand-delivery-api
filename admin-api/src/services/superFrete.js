// admin-api/src/services/superFrete.js
// Cria o envio (etiqueta) na SuperFrete para pedidos pagos com entrega pelos Correios.
// Contrato: https://developers.superfrete.com/openapi.yaml
//   POST /api/v0/cart      -> cria a etiqueta (status "pending", aparece no carrinho do painel)
//   POST /api/v0/checkout  -> paga a etiqueta com o saldo da carteira (só se SUPERFRETE_PAGAR_ETIQUETA=true)

const axios = require('axios');

const BASE = (process.env.SUPERFRETE_API_BASE || 'https://api.superfrete.com').replace(/\/+$/, '');
const USER_AGENT = process.env.SUPERFRETE_USER_AGENT || 'DCBrand/1.0 (contato@dcbrand.com.br)';

// 1 = PAC, 2 = SEDEX, 17 = Mini Envios
const SERVICOS = { PAC: 1, SEDEX: 2, MINI: 17 };
const NOMES_SERVICO = { 1: 'PAC', 2: 'SEDEX', 17: 'Mini Envios' };

const soDigitos = v => String(v ?? '').replace(/\D/g, '');

function headers() {
  const t = (process.env.SUPERFRETE_API_KEY || '').trim();
  if (!t) throw new Error('SUPERFRETE_API_KEY não configurada na admin-api');
  return {
    Authorization: `Bearer ${t}`,
    'User-Agent': USER_AGENT,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
}

// Entrega que precisa de etiqueta (Correios via SuperFrete)
function ehEntregaCorreios(order) {
  const txt = `${order.shipping_method || ''} ${order.shipping_service_name || ''}`;
  return Boolean(order.shipping_service_id) || /correio|superfrete|\bpac\b|sedex|mini ?envio/i.test(txt);
}

// Aceita o endereço em vários formatos (site, metadata do Mercado Pago, ViaCEP)
function normalizarEndereco(a) {
  if (!a || typeof a !== 'object') return undefined;
  const e = {
    street: a.street || a.address || a.logradouro || a.rua,
    number: a.number || a.numero,
    complement: a.complement || a.complemento,
    neighborhood: a.neighborhood || a.district || a.bairro,
    city: a.city || a.cidade || a.localidade,
    state: a.state || a.uf || a.state_abbr || a.estado,
    zipCode: soDigitos(a.zipCode || a.zip_code || a.cep || a.postal_code) || undefined
  };
  Object.keys(e).forEach(k => (e[k] === undefined || e[k] === '') && delete e[k]);
  return Object.keys(e).length ? e : undefined;
}

function idDoServico(order) {
  const id = Number(order.shipping_service_id);
  if (id) return id;
  const txt = `${order.shipping_service_name || ''} ${order.shipping_method || ''}`;
  if (/sedex/i.test(txt)) return SERVICOS.SEDEX;
  if (/mini/i.test(txt)) return SERVICOS.MINI;
  if (/\bpac\b/i.test(txt)) return SERVICOS.PAC;
  return null;
}

function pacote(order) {
  const p = order.shipping_package || {};
  // Correios recusa caixa abaixo de 2 x 11 x 16 cm
  return {
    height: Math.max(Number(p.height) || Number(process.env.CAIXA_ALTURA_CM) || 10, 2),
    width: Math.max(Number(p.width) || Number(process.env.CAIXA_LARGURA_CM) || 11, 11),
    length: Math.max(Number(p.length) || Number(process.env.CAIXA_COMPRIMENTO_CM) || 16, 16),
    weight: Number(p.weight) || Number(process.env.SUPERFRETE_PESO_PADRAO_KG) || 0.3
  };
}

function remetente() {
  const r = {
    name: process.env.SUPERFRETE_REMETENTE_NOME,
    address: process.env.SUPERFRETE_REMETENTE_ENDERECO,
    number: process.env.SUPERFRETE_REMETENTE_NUMERO,
    complement: process.env.SUPERFRETE_REMETENTE_COMPLEMENTO,
    district: process.env.SUPERFRETE_REMETENTE_BAIRRO,
    city: process.env.SUPERFRETE_REMETENTE_CIDADE,
    state_abbr: (process.env.SUPERFRETE_REMETENTE_UF || '').toUpperCase(),
    postal_code: soDigitos(process.env.SUPERFRETE_REMETENTE_CEP || process.env.CORREIOS_CEP_ORIGEM),
    phone: soDigitos(process.env.SUPERFRETE_REMETENTE_TELEFONE) || undefined,
    email: process.env.SUPERFRETE_REMETENTE_EMAIL || undefined
  };
  const faltando = ['name', 'address', 'district', 'city', 'state_abbr', 'postal_code']
    .filter(k => !r[k]).map(k => `SUPERFRETE_REMETENTE_${{ name: 'NOME', address: 'ENDERECO', district: 'BAIRRO', city: 'CIDADE', state_abbr: 'UF', postal_code: 'CEP' }[k]}`);
  if (faltando.length) throw new Error(`Remetente incompleto na admin-api: configure ${faltando.join(', ')}`);
  return r;
}

/** Monta o corpo do POST /api/v0/cart. Lança erro dizendo o que falta. */
function montarEnvio(order) {
  const end = normalizarEndereco(order.shippingAddress) || {};
  const faltando = [];
  if (!end.street) faltando.push('rua');
  if (!end.neighborhood) faltando.push('bairro');
  if (!end.city) faltando.push('cidade');
  if (!end.state) faltando.push('UF');
  if (!end.zipCode || end.zipCode.length !== 8) faltando.push('CEP');
  const servico = idDoServico(order);
  if (!servico) faltando.push('serviço (PAC/SEDEX/Mini Envios)');
  // a SuperFrete exige nome e sobrenome do destinatário
  if (String(order.customer?.name || '').trim().split(/\s+/).length < 2) faltando.push('nome completo do cliente');
  if (faltando.length) throw new Error(`Pedido sem dados para a etiqueta: ${faltando.join(', ')}`);

  const tel = soDigitos(order.customer?.phone).replace(/^55(?=\d{10,11}$)/, '');
  const doc = soDigitos(order.customer?.cpf || order.customer?.document);

  const corpo = {
    from: remetente(),
    to: {
      name: order.customer?.name || 'Cliente',
      address: end.street,
      number: end.number || 'S/N',
      complement: end.complement || undefined,
      district: end.neighborhood,
      city: end.city,
      state_abbr: String(end.state).toUpperCase().slice(0, 2),
      postal_code: end.zipCode,
      // e-mail inválido (ex.: "sem-email@mercadopago") faz a SuperFrete recusar a etiqueta: só envia se for válido
      email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(order.customer?.email || '') ? order.customer.email : undefined,
      phone: tel.length === 10 || tel.length === 11 ? tel : undefined,
      document: doc.length === 11 || doc.length === 14 ? doc : undefined
    },
    service: servico,
    volumes: pacote(order),
    options: {
      insurance_value: null,
      use_insurance_value: false,
      receipt: false,
      own_hand: false
    },
    platform: 'DC Brand'
  };

  // Declaração de conteúdo: nos Correios exige CPF/CNPJ do destinatário
  if (corpo.to.document) {
    corpo.products = (order.items || []).map(i => ({
      name: [i.productName, i.variantName].filter(Boolean).join(' - ').slice(0, 100) || 'Produto',
      quantity: Number(i.quantity) || 1,
      unitary_value: Number(i.finalPrice ?? i.price) || 0
    }));
  }
  return corpo;
}

/**
 * Cria a etiqueta na SuperFrete e grava o id no pedido (não salva o pedido; quem chama salva).
 * Não cria duas vezes: se o pedido já tem shipping_id, não faz nada.
 */
async function criarEnvio(order, { pagar } = {}) {
  if (order.shipping_id) return { jaExistia: true, id: order.shipping_id };

  const corpo = montarEnvio(order);
  let r;
  try {
    r = await axios.post(`${BASE}/api/v0/cart`, corpo, { headers: headers(), timeout: 20000 });
  } catch (e) {
    const det = e.response?.data ? JSON.stringify(e.response.data).slice(0, 500) : e.message;
    throw new Error(`SuperFrete recusou a etiqueta (${e.response?.status || 'sem resposta'}): ${det}`);
  }
  const envio = r.data || {};
  if (!envio.id) throw new Error(`SuperFrete não devolveu o id da etiqueta: ${JSON.stringify(envio).slice(0, 300)}`);

  order.shipping_id = String(envio.id);
  // deixa o pedido coerente com a etiqueta (pedidos sem forma de entrega ficavam como "moto_boy")
  if (!order.shipping_method || order.shipping_method === 'moto_boy') order.shipping_method = 'correios';
  order.shipping_service_id = corpo.service;
  order.shipping_service_name = order.shipping_service_name || NOMES_SERVICO[corpo.service] || `Serviço ${corpo.service}`;
  order.shipping_label_price = Number(envio.price) || undefined;
  order.shipping_status = envio.status || 'pending';
  order.shipping_error = undefined;
  order.shipping_created_at = new Date();

  const pagarAgora = pagar ?? String(process.env.SUPERFRETE_PAGAR_ETIQUETA).toLowerCase() === 'true';
  if (pagarAgora) {
    try {
      const c = await axios.post(`${BASE}/api/v0/checkout`, { orders: [order.shipping_id] },
        { headers: headers(), timeout: 20000 });
      const pago = c.data?.purchase?.orders?.[0] || {};
      order.shipping_status = c.data?.purchase?.status || 'paid';
      registrarEvento(order, 'paid', 'Etiqueta de envio emitida');
      order.shipping_tracking = pago.tracking || order.shipping_tracking;
      order.shipping_label_url = pago.print?.url || order.shipping_label_url;
    } catch (e) {
      // etiqueta criada, mas não paga (ex.: saldo insuficiente): fica no carrinho do painel
      order.shipping_error = `Etiqueta criada, mas não paga: ${e.response?.data?.message || e.response?.data?.error || e.message}`;
    }
  }
  return { id: order.shipping_id, status: order.shipping_status, price: order.shipping_label_price };
}

module.exports = { criarEnvio, montarEnvio, ehEntregaCorreios, normalizarEndereco };

// ============================================================================
// Acompanhamento do envio (webhook da SuperFrete + conciliação)
// ============================================================================

// ordem dos estados da etiqueta; eventos podem chegar fora de ordem, então nunca "volta"
const ORDEM = { pending: 0, created: 0, released: 1, paid: 1, generated: 2, posted: 3, delivered: 4 };
const NOME_STATUS = {
  pending: 'pending', created: 'pending', released: 'paid', paid: 'paid',
  generated: 'generated', posted: 'posted', delivered: 'delivered',
  canceled: 'cancelled', cancelled: 'cancelled', expired: 'cancelled'
};

const DESCRICAO = {
  paid: 'Etiqueta de envio emitida',
  generated: 'Pedido embalado, aguardando postagem',
  posted: 'Pedido postado nos Correios',
  delivered: 'Pedido entregue',
  cancelled: 'Envio cancelado'
};

/** Guarda um passo no histórico do envio, sem repetir o último. */
function registrarEvento(order, tipo, descricao, at) {
  if (!descricao) return;
  order.shipping_events = order.shipping_events || [];
  const ultimo = order.shipping_events[order.shipping_events.length - 1];
  if (ultimo && ultimo.descricao === descricao) return;
  order.shipping_events.push({ at: at ? new Date(at) : new Date(), tipo, descricao });
}

/** Aplica no pedido o estado da etiqueta vindo do webhook (data) ou da consulta (order/info). */
function aplicarStatusEnvio(order, d) {
  const novo = NOME_STATUS[String(d.status || '').toLowerCase()];
  const atual = order.shipping_status || 'pending';
  const dataDoPasso = { paid: d.paid_at, generated: d.generated_at, posted: d.posted_at,
                        delivered: d.delivered_at, cancelled: d.canceled_at };
  if (novo && novo !== atual && novo !== 'pending' &&
      (novo === 'cancelled' ? (ORDEM[atual] ?? 0) < ORDEM.posted : (ORDEM[novo] ?? 0) > (ORDEM[atual] ?? 0))) {
    registrarEvento(order, novo, DESCRICAO[novo], dataDoPasso[novo]);
  }
  if (novo === 'cancelled') {
    if ((ORDEM[atual] ?? 0) < ORDEM.posted) order.shipping_status = 'cancelled';
  } else if (novo && (ORDEM[novo] ?? 0) >= (ORDEM[atual] ?? 0)) {
    order.shipping_status = novo;
  }
  if (d.tracking) order.shipping_tracking = d.tracking;
  if (d.tracking_url) order.shipping_tracking_url = d.tracking_url;
  if (d.print?.url) order.shipping_label_url = d.print.url;
  if (d.posted_at && !order.shippedAt) order.shippedAt = new Date(d.posted_at);
  if (order.shipping_status === 'posted' && !order.shippedAt) order.shippedAt = new Date();
  if (order.shipping_status === 'delivered') {
    order.deliveredAt = order.deliveredAt || new Date(d.delivered_at || Date.now());
    if (order.status === 'approved') order.status = 'completed';
  }
  order.shipping_error = order.shipping_status === 'cancelled' ? 'Etiqueta cancelada na SuperFrete' : undefined;
}

/** Valida a assinatura X-ME-Signature (HMAC-SHA256, hex, sobre o corpo bruto). */
function assinaturaValida(corpoBruto, assinatura) {
  const segredo = (process.env.SUPERFRETE_WEBHOOK_SECRET || '').trim();
  if (!segredo || !corpoBruto || !assinatura) return false;
  const crypto = require('crypto');
  const esperado = crypto.createHmac('sha256', segredo).update(corpoBruto).digest('hex');
  const a = Buffer.from(esperado, 'utf8');
  const b = Buffer.from(String(assinatura).trim().toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function consultarEnvio(id) {
  const r = await axios.get(`${BASE}/api/v0/order/info/${encodeURIComponent(id)}`, { headers: headers(), timeout: 15000 });
  return r.data || {};
}

/** Cadastra na SuperFrete a URL que recebe os avisos. Devolve o secret_token (aparece só uma vez). */
async function criarWebhookApp(url) {
  const r = await axios.post(`${BASE}/api/v0/webhook`, {
    name: 'DC Brand painel',
    url,
    events: ['order.created', 'order.released', 'order.generated', 'order.posted',
             'order.delivered', 'order.cancelled', 'tracking.updated']
  }, { headers: headers(), timeout: 15000 });
  return r.data;
}

module.exports.aplicarStatusEnvio = aplicarStatusEnvio;
module.exports.assinaturaValida = assinaturaValida;
module.exports.consultarEnvio = consultarEnvio;
module.exports.criarWebhookApp = criarWebhookApp;

const NOME_PAGAMENTO = { approved: 'Pagamento aprovado', pending: 'Aguardando pagamento',
  processing: 'Pagamento em análise', rejected: 'Pagamento recusado', refunded: 'Pagamento estornado' };

/**
 * Visão do pedido para o cliente ("Meus pedidos"): status, rastreio e linha do tempo da entrega.
 * Não expõe dados internos (notas, ids do Mercado Pago, custo da etiqueta).
 */
function pedidoParaCliente(order) {
  const st = order.shipping_status;
  const pago = order.paymentStatus === 'approved';
  const correios = ehEntregaCorreios(order);
  // pedido trazido do Mercado Pago depois da venda: a data real é a do pagamento
  const recebido = [order.createdAt, order.approvedAt].filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0] || null;
  const etapas = [
    { chave: 'recebido', titulo: 'Pedido recebido', feito: true, data: recebido },
    { chave: 'pago', titulo: 'Pagamento aprovado', feito: pago, data: order.approvedAt || null }
  ];
  if (correios) {
    const passo = ORDEM[st] ?? -1;
    etapas.push(
      { chave: 'preparando', titulo: 'Preparando envio', feito: pago && (passo >= ORDEM.paid || Boolean(order.shipping_id)),
        data: order.shipping_created_at || null },
      { chave: 'postado', titulo: 'Postado nos Correios', feito: passo >= ORDEM.posted, data: order.shippedAt || null },
      { chave: 'entregue', titulo: 'Entregue', feito: passo >= ORDEM.delivered || order.status === 'completed',
        data: order.deliveredAt || null }
    );
  } else {
    etapas.push(
      { chave: 'saiu', titulo: 'Saiu para entrega', feito: Boolean(order.shippedAt), data: order.shippedAt || null },
      { chave: 'entregue', titulo: 'Entregue', feito: order.status === 'completed', data: order.deliveredAt || null }
    );
  }
  const atual = [...etapas].reverse().find(e => e.feito);
  return {
    pedido: order.externalReference,
    criado_em: recebido,
    status: order.status === 'cancelled' ? 'Cancelado'
      : order.status === 'refunded' ? 'Estornado'
      : (st === 'cancelled' ? 'Envio cancelado' : atual?.titulo),
    pagamento: NOME_PAGAMENTO[order.paymentStatus] || order.paymentStatus,
    pago,
    total_pago: order.total,
    entrega: {
      metodo: correios ? 'Correios' : (order.shipping_method || null),
      servico: order.shipping_service_name || null,
      codigo_rastreio: order.shipping_tracking || null,
      link_rastreio: order.shipping_tracking_url || null,
      ultima_movimentacao: order.shipping_last_event || null,
      postado_em: order.shippedAt || null,
      entregue_em: order.deliveredAt || null
    },
    etapas,
    historico: (order.shipping_events || []).map(e => ({ data: e.at, descricao: e.descricao }))
      .sort((a, b) => new Date(b.data) - new Date(a.data)),
    itens: (order.items || []).map(i => ({ nome: i.productName, variacao: i.variantName || null,
                                            quantidade: i.quantity, preco: i.finalPrice ?? i.price }))
  };
}

module.exports.registrarEvento = registrarEvento;
module.exports.pedidoParaCliente = pedidoParaCliente;
