/**
 * DC BRAND - DELIVERY + PAYMENT API v2.3
 * - Frete: cotação real da SuperFrete (sem valores inventados quando falha)
 * - Pagamento: link de produção do Mercado Pago quando o token é de produção
 * - Diagnóstico: GET /api/v1/diagnostico
 */

const express = require('express');
const axios = require('axios');
const cors = require('cors');
const helmet = require('helmet');
require('dotenv').config();

const app = express();

app.use(helmet());
app.use(express.json());
app.use(cors({
  origin: (process.env.CORS_ORIGIN || '*').split(','),
  credentials: true
}));

const MP_ACCESS_TOKEN = (process.env.MERCADO_PAGO_ACCESS_TOKEN || '').trim();
const MP_API_BASE = 'https://api.mercadopago.com';
// Token de teste do Mercado Pago começa com "TEST-"; o de produção, com "APP_USR-".
const MP_MODO_TESTE = MP_ACCESS_TOKEN.startsWith('TEST-');

const SUPERFRETE_API_KEY = (process.env.SUPERFRETE_API_KEY || '').trim();
// Produção: https://api.superfrete.com | Sandbox: https://sandbox.superfrete.com
// (o token é diferente em cada ambiente)
const SUPERFRETE_API_BASE = (process.env.SUPERFRETE_API_BASE || 'https://api.superfrete.com').replace(/\/+$/, '');
const SUPERFRETE_USER_AGENT = process.env.SUPERFRETE_USER_AGENT || 'DCBrand/1.0 (contato@dcbrand.com.br)';
const CORREIOS_CEP_ORIGEM = (process.env.CORREIOS_CEP_ORIGEM || '50010020').replace(/\D/g, '');

// Caixa padrão (cm). Correios recusa caixas abaixo de 2 x 11 x 16 cm.
const CAIXA_PADRAO = {
  height: Number(process.env.CAIXA_ALTURA_CM || 10),
  width: Number(process.env.CAIXA_LARGURA_CM || 11),
  length: Number(process.env.CAIXA_COMPRIMENTO_CM || 16)
};

// URLs do Mercado Pago (configuráveis no Vercel)
const FRONTEND_URL = (process.env.FRONTEND_URL || 'https://dcbrand-test.lovable.app').replace(/\/+$/, '');
// Aviso de pagamento do Mercado Pago -> painel (admin-api). Registra a venda mesmo se o cliente
// não voltar para o site.
const MP_NOTIFICATION_URL = process.env.MP_NOTIFICATION_URL || 'https://dcbrand-api.vercel.app/api/admin/orders/webhook';

const NEIGHBORHOODS = require('./delivery-neighborhoods.json') || [];

/**
 * Cota o frete na SuperFrete. Devolve { ok, options, erro, detalhe }.
 * Não inventa valores: se a SuperFrete falhar, ok = false e o motivo vem em erro/detalhe.
 */
async function cotarSuperFrete({ cep_destino, weight_kg, height, width, length }) {
  if (!SUPERFRETE_API_KEY) {
    return { ok: false, erro: 'SUPERFRETE_API_KEY não configurada no servidor' };
  }
  const payload = {
    from: { postal_code: CORREIOS_CEP_ORIGEM },
    to: { postal_code: String(cep_destino).replace(/\D/g, '') },
    services: '1,2,17,3,31,33', // 1=PAC, 2=SEDEX, 17=Mini Envios, 3=Jadlog, 31=Loggi, 33=J&T
    options: { own_hand: false, receipt: false, insurance_value: 0, use_insurance_value: false },
    package: {
      height: Number(height) || CAIXA_PADRAO.height,
      width: Number(width) || CAIXA_PADRAO.width,
      length: Number(length) || CAIXA_PADRAO.length,
      weight: Number(weight_kg)
    }
  };

  try {
    const response = await axios.post(`${SUPERFRETE_API_BASE}/api/v0/calculator`, payload, {
      timeout: 15000,
      headers: {
        'Authorization': `Bearer ${SUPERFRETE_API_KEY}`,
        'User-Agent': SUPERFRETE_USER_AGENT,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      }
    });

    // A SuperFrete devolve uma lista de serviços (aceita também { data: [...] } por garantia)
    const corpo = response.data;
    const lista = Array.isArray(corpo) ? corpo
      : Array.isArray(corpo?.data) ? corpo.data
      : Array.isArray(corpo?.services) ? corpo.services
      : [];

    const options = lista
      .filter(c => !c.has_error && !c.error && c.price != null && !isNaN(parseFloat(c.price)))
      .map(c => ({
        service_code: c.id ?? c.service_code ?? null,
        service_id: c.id ?? c.service_id ?? null,
        service_name: c.name || c.service_name || 'Serviço',
        carrier: c.company?.name || null,
        price: Math.round(parseFloat(c.price) * 100) / 100,
        estimated_days: Number(c.delivery_time ?? c.delivery_range?.max ?? c.estimated_days ?? 0)
      }));

    if (!options.length) {
      const erros = lista.filter(c => c.has_error || c.error).map(c => `${c.name || c.id}: ${c.error || 'erro'}`);
      console.error('SuperFrete sem serviços disponíveis:', JSON.stringify(corpo).slice(0, 1000));
      return {
        ok: false,
        erro: 'Nenhum serviço de frete disponível para este CEP/pacote',
        detalhe: erros.length ? erros : corpo
      };
    }
    return { ok: true, options };
  } catch (error) {
    const status = error.response?.status;
    const detalhe = error.response?.data || error.message;
    console.error('SuperFrete error:', status, JSON.stringify(detalhe).slice(0, 1000));
    return {
      ok: false,
      erro: status === 401 || status === 403
        ? 'Token da SuperFrete recusado (confira se é o token de PRODUÇÃO e se a URL é a de produção)'
        : 'Falha ao consultar a SuperFrete',
      status,
      detalhe
    };
  }
}

function respostaFrete(res, tipoCampo, cotacao, total_value) {
  if (!cotacao.ok) {
    return res.status(502).json({
      success: false,
      error: cotacao.erro,
      details: cotacao.detalhe,
      upstream_status: cotacao.status
    });
  }
  const cheapest = cotacao.options.reduce((min, c) => (c.price < min.price ? c : min), cotacao.options[0]);
  return res.json({
    success: true,
    data: {
      [tipoCampo.chave]: tipoCampo.valor,
      options: cotacao.options,
      default_option: cheapest,
      final_total: (Number(total_value) || 0) + cheapest.price
    }
  });
}

// ============================================================================
// 🚚 DELIVERIES
// ============================================================================

app.get('/api/v1/deliveries/neighborhoods', (req, res) => {
  try {
    res.json({
      success: true,
      total: NEIGHBORHOODS.length,
      data: NEIGHBORHOODS
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/v1/deliveries/calculate-motoboy', (req, res) => {
  try {
    const { neighborhood_id, total_value } = req.body;
    if (!neighborhood_id) {
      return res.status(400).json({ success: false, error: 'neighborhood_id é obrigatório' });
    }

    const neighborhood = NEIGHBORHOODS.find(n => n.id == neighborhood_id);
    if (!neighborhood) {
      return res.status(404).json({ success: false, error: 'Bairro não encontrado' });
    }

    res.json({
      success: true,
      data: {
        method: 'motoboy',
        neighborhood: neighborhood.name,
        price: neighborhood.price,
        final_total: (total_value || 0) + neighborhood.price
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * ✅ CORRIGIDO: Retorna TODAS as opções de frete (PAC, SEDEX, JADLOG, LOGGI, etc)
 */
app.post('/api/v1/deliveries/calculate-correios', async (req, res) => {
  try {
    const { cep_destino, weight_kg, total_value, height, width, length } = req.body;
    if (!cep_destino || !weight_kg) {
      return res.status(400).json({ success: false, error: 'cep_destino e weight_kg são obrigatórios' });
    }
    const cotacao = await cotarSuperFrete({ cep_destino, weight_kg, height, width, length });
    return respostaFrete(res, { chave: 'method', valor: 'superfrete' }, cotacao, total_value);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * ✅ QUOTE unificado - retorna TODAS as opções
 */
app.post('/api/v1/deliveries/quote', async (req, res) => {
  try {
    const { type, neighborhood_id, cep_destino, weight_kg, total_value } = req.body;

    if (!type) {
      return res.status(400).json({
        success: false,
        error: 'type é obrigatório (motoboy ou correios)'
      });
    }

    if (type === 'motoboy') {
      if (!neighborhood_id) {
        return res.status(400).json({ success: false, error: 'neighborhood_id é obrigatório' });
      }
      const neighborhood = NEIGHBORHOODS.find(n => n.id == neighborhood_id);
      if (!neighborhood) {
        return res.status(404).json({ success: false, error: 'Bairro não encontrado' });
      }
      return res.json({
        success: true,
        data: {
          type: 'motoboy',
          neighborhood: neighborhood.name,
          price: neighborhood.price,
          final_total: (total_value || 0) + neighborhood.price
        }
      });
    }

    if (type === 'correios') {
      if (!cep_destino || !weight_kg) {
        return res.status(400).json({ success: false, error: 'cep_destino e weight_kg são obrigatórios' });
      }
      const { height, width, length } = req.body;
      const cotacao = await cotarSuperFrete({ cep_destino, weight_kg, height, width, length });
      return respostaFrete(res, { chave: 'type', valor: 'correios' }, cotacao, total_value);
    }

    res.status(400).json({ success: false, error: 'type inválido' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ✅ Buscar bairros por CEP
app.post('/api/v1/deliveries/neighborhoods-by-cep', async (req, res) => {
  try {
    const { cep } = req.body;
    const cepLimpo = cep.replace(/\D/g, '');

    console.log('Buscando bairros para CEP:', cepLimpo);

    const cepResponse = await fetch(`https://viacep.com.br/ws/${cepLimpo}/json/`);
    const cepData = await cepResponse.json();

    if (cepData.erro) {
      return res.status(400).json({
        success: false,
        error: 'CEP não encontrado'
      });
    }

    const bairroViacep = cepData.bairro || 'Centro';
    const cidade = cepData.localidade;
    const estado = cepData.uf;

    const bairrosDisponiveis = NEIGHBORHOODS.filter(n => n.active !== false);

    res.json({
      success: true,
      cep: cepLimpo,
      cidade: cidade,
      estado: estado,
      bairro_viacep: bairroViacep,
      bairros_disponiveis: bairrosDisponiveis.map(b => ({
        id: b.id,
        name: b.name,
        price: b.price,
        region: b.region
      }))
    });

  } catch (error) {
    console.error('Erro ao buscar bairros:', error);
    res.status(500).json({
      success: false,
      error: 'Erro ao buscar bairros'
    });
  }
});

// Correios/SuperFrete precisa ter frete cobrado
const ENTREGA_COM_FRETE = /correio|superfrete|\bpac\b|sedex|mini ?envio/i;
const centavos = v => Math.round((Number(v) || 0) * 100);

// O checkout pode mandar o item com nomes de campo diferentes (name/title/productName,
// price/finalPrice/unit_price, variant/color/size...). Normalizar aqui é o que garante
// que o Mercado Pago — e depois o painel/e-mail da loja — recebam O QUE foi comprado,
// e não um item genérico "Produto DC Brand" com o valor do subtotal.
const NOMES_GENERICOS = new Set([
  'produto', 'produtos', 'item', 'itens',
  'produto dc brand', 'produtos dc brand', 'compra dc brand', 'dc brand'
]);
const textoItem = v => (v == null || String(v).trim() === '' ? undefined : String(v).trim());
const numeroItem = v => {
  if (v == null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d,.-]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
};

function normalizarItemCheckout(i) {
  if (!i || typeof i !== 'object') return null;
  const nome = textoItem(i.productName || i.product_name || i.name || i.title || i.nome ||
    i.product?.name || i.product?.title);
  const variacao = [...new Set([
    textoItem(i.variantName || i.variant_name || i.variation_name || i.variation ||
      (typeof i.variant === 'string' ? i.variant : i.variant?.name) ||
      i.selected_variant?.name || i.selectedVariant?.name),
    textoItem(i.color || i.cor || i.shade || i.tom),
    textoItem(i.size || i.tamanho)
  ].filter(Boolean))].join(' / ') || undefined;
  const preco = numeroItem(i.finalPrice ?? i.final_price ?? i.sale_price ?? i.discounted_price ??
    i.price ?? i.unit_price ?? i.base_price ?? i.preco ?? i.product?.price ?? i.product?.base_price) ?? 0;
  const img = i.image || i.image_url || i.picture_url || i.thumbnail ||
    i.product?.image || i.product?.images?.[0]?.url || i.images?.[0]?.url || i.images?.[0];
  return {
    product_id: textoItem(i.productId || i.product_id || i.product?.id || i.product?._id || i.id || i.sku) || null,
    variant_id: textoItem(i.variantId || i.variant_id || i.variation_id ||
      i.variant?.id || i.variant?._id || i.selected_variant?.id || i.selectedVariant?.id) || null,
    name: nome && !NOMES_GENERICOS.has(nome.toLowerCase()) ? nome : null,
    variant_name: variacao || null,
    price: preco,
    quantity: Math.max(1, Math.round(numeroItem(i.quantity ?? i.qty ?? i.quantidade ?? i.qtd) || 1)),
    picture_url: textoItem(typeof img === 'string' ? img : img?.url) || null
  };
}

function normalizarItensCheckout(body) {
  const bruto = body?.items || body?.cart_items || body?.cart || body?.order_items || body?.produtos;
  return Array.isArray(bruto) ? bruto.map(normalizarItemCheckout).filter(Boolean) : [];
}

/**
 * Itens cobrados no Mercado Pago: produtos + frete + taxa do cartão.
 * Se o front não mandar delivery_fee mas o total for maior que produtos + taxa, a diferença
 * vira o frete, para o valor cobrado bater com o total mostrado ao cliente.
 */
function montarItensMP({ items, card_tax, delivery_fee, total, delivery_method, nomeServico }) {
  // items já normalizados (normalizarItensCheckout): nome e variação vão no título,
  // para a loja enxergar o que foi comprado também no painel do Mercado Pago
  const mp_items = items.map(item => ({
    ...(item.product_id ? { id: String(item.variant_id || item.product_id) } : {}),
    title: [item.name || 'Produto DC Brand', item.variant_name].filter(Boolean).join(' - ').slice(0, 256),
    ...(item.variant_name ? { description: `Variação: ${item.variant_name}`.slice(0, 256) } : {}),
    quantity: Number(item.quantity) || 1,
    unit_price: Number(item.price) || 0,
    picture_url: item.picture_url || 'https://dcbrand.lovable.app/logo.png'
  }));
  const somaProdutos = mp_items.reduce((s, i) => s + centavos(i.unit_price) * i.quantity, 0);
  const taxa = centavos(card_tax);
  let frete = centavos(delivery_fee);
  let aviso = null;

  if (!frete && total) {
    const diferenca = centavos(total) - somaProdutos - taxa;
    if (diferenca > 0) {
      frete = diferenca;
      aviso = `delivery_fee não enviado; usando a diferença do total como frete (R$ ${(diferenca / 100).toFixed(2)})`;
    }
  }
  if (!frete && delivery_method && ENTREGA_COM_FRETE.test(String(delivery_method))) {
    aviso = 'BLOQUEADO: entrega pelos Correios sem valor de frete. Envie delivery_fee com o preço da opção escolhida.';
  }

  if (frete > 0) {
    const servico = nomeServico || delivery_method || 'entrega';
    mp_items.push({ title: `Frete (${servico})`, quantity: 1, unit_price: frete / 100 });
  }
  if (taxa > 0) {
    mp_items.push({ title: 'Taxa de Cartão', quantity: 1, unit_price: taxa / 100 });
  }

  const cobrado = somaProdutos + frete + taxa;
  if (total && cobrado !== centavos(total) && !aviso) {
    aviso = `soma cobrada (R$ ${(cobrado / 100).toFixed(2)}) diferente do total enviado (R$ ${Number(total).toFixed(2)})`;
  }
  return { mp_items, frete: frete / 100, aviso };
}

// ============================================================================
// 💳 PAYMENTS
// ============================================================================

app.post('/api/v1/payments/create-preference', async (req, res) => {
  try {
    const { order_id, customer_name, customer_email, customer_phone, customer_cpf, subtotal, card_tax, total,
            shipping_address, delivery_method } = req.body;
    // itens do carrinho, normalizados (aceita items/cart/cart_items e vários nomes de campo)
    const items = normalizarItensCheckout(req.body);
    // aceita os nomes que o front costuma usar para o frete escolhido
    const delivery_fee = req.body.delivery_fee ?? req.body.shipping_fee ?? req.body.shipping_price ?? req.body.frete;
    const servicoFrete = req.body.shipping_service_id ?? req.body.service_id ?? req.body.shipping_option?.service_id ?? null;
    const nomeServico = req.body.shipping_service_name ?? req.body.shipping_option?.service_name ?? null;
    const pacoteFrete = req.body.shipping_package ?? req.body.package ?? null;

    if (!customer_email || !items.length || !total) {
      return res.status(400).json({
        success: false,
        error: 'Campos obrigatórios: customer_email, items, total'
      });
    }
    if (items.some(i => !i.name)) {
      // Sem nome de produto a loja não sabe o que separar/entregar. Não bloqueia a
      // venda, mas o aviso fica no log e na resposta para o checkout ser corrigido:
      // envie cada produto do carrinho (name, variant_name, quantity, price),
      // não um item genérico com o subtotal.
      console.warn(`create-preference ${order_id || ''}: item sem nome de produto no carrinho. ` +
        'O checkout precisa enviar os produtos reais em items[].');
    }

    const { mp_items, frete, aviso } = montarItensMP({ items, card_tax, delivery_fee, total, delivery_method, nomeServico });
    if (aviso) {
      console.warn(`create-preference ${order_id || ''}: ${aviso}`);
      if (aviso.startsWith('BLOQUEADO')) {
        return res.status(400).json({ success: false, error: aviso.replace(/^BLOQUEADO: /, '') });
      }
    }

    const preference = {
      items: mp_items,
      payer: {
        name: customer_name || 'Cliente',
        email: customer_email,
        phone: (() => {
          const tel = (customer_phone || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
          return tel.length >= 10
            ? { area_code: tel.slice(0, 2), number: tel.slice(2) }
            : { area_code: '81', number: tel || '000000000' };
        })(),
        ...(String(customer_cpf || '').replace(/\D/g, '').length === 11
          ? { identification: { type: 'CPF', number: String(customer_cpf).replace(/\D/g, '') } } : {}),
        // ✅ CORRIGIDO: Adiciona endereço de cobrança para validação do MP
        ...(shipping_address ? {
          address: {
            zip_code: (shipping_address.postalCode || shipping_address.zipCode || '').replace(/\D/g, ''),
            street_name: shipping_address.street || '',
            street_number: shipping_address.number || ''
          }
        } : {})
      },
      back_urls: {
        success: `${FRONTEND_URL}/checkout/success`,
        failure: `${FRONTEND_URL}/checkout/failure`,
        pending: `${FRONTEND_URL}/checkout/pending`
      },
      auto_return: 'approved',
      external_reference: order_id || `order-${Date.now()}`,
      ...(MP_NOTIFICATION_URL ? { notification_url: MP_NOTIFICATION_URL } : {}),
      statement_descriptor: 'DC BRAND BELEZA',
      // dados do pedido junto do pagamento: se o site não enviar o pedido ao painel,
      // o aviso do Mercado Pago consegue montar o pedido sozinho
      metadata: {
        delivery_fee: frete, subtotal: subtotal || 0, total: total,
        customer_name: customer_name || null, customer_email: customer_email || null,
        customer_phone: customer_phone || null,
        customer_cpf: customer_cpf ? String(customer_cpf).replace(/\D/g, '') : null,
        delivery_method: delivery_method || null,
        shipping_service_id: servicoFrete != null ? Number(servicoFrete) : null,
        shipping_service_name: nomeServico,
        shipping_package: pacoteFrete,
        shipping_address: shipping_address || null,
        // itens completos (produto, variação, quantidade, preço): é daqui que o
        // webhook monta/repara o pedido e o e-mail de nova venda para a loja
        items: items.map(i => ({
          product_id: i.product_id, variant_id: i.variant_id,
          name: i.name, variant_name: i.variant_name,
          price: i.price, quantity: i.quantity, picture_url: i.picture_url
        }))
      }
    };

    const response = await axios.post(`${MP_API_BASE}/checkout/preferences`, preference, {
      headers: { 'Authorization': `Bearer ${MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json' }
    });

    const preference_data = response.data;

    // Com token de PRODUÇÃO, o link certo é o init_point. O front (Lovable) redireciona para
    // sandbox_checkout_url, então, em produção, esse campo também recebe o link real.
    const url_teste = preference_data.sandbox_init_point;
    const url_real = preference_data.init_point;
    const url = MP_MODO_TESTE ? url_teste : url_real;

    res.json({
      success: true,
      data: {
        preference_id: preference_data.id,
        checkout_url: url,
        sandbox_checkout_url: url,
        modo: MP_MODO_TESTE ? 'teste' : 'producao',
        total: total,
        frete_cobrado: frete,
        order_id: order_id
      }
    });
  } catch (error) {
    console.error('Mercado Pago error:', error.response?.status, JSON.stringify(error.response?.data || error.message).slice(0, 1000));
    res.status(500).json({
      success: false,
      error: 'Erro ao processar pagamento',
      details: error.response?.data?.message || error.message
    });
  }
});

// ============================================================================
// 💳 WEBHOOK - Mercado Pago notifica pagamento
// ============================================================================

app.post('/api/v1/payments/webhook', async (req, res) => {
  try {
    // ✅ CORRIGIDO: lê do BODY, não da query!
    const { type, data } = req.body;

    console.log('Webhook Mercado Pago:', { type, data });

    if (type === 'payment') {
      const payment_id = data.id;

      const payment_info = await axios.get(
        `${MP_API_BASE}/v1/payments/${payment_id}`,
        {
          headers: { 'Authorization': `Bearer ${MP_ACCESS_TOKEN}` }
        }
      );

      const payment = payment_info.data;

      console.log('Pagamento recebido:', {
        id: payment.id,
        status: payment.status,
        amount: payment.transaction_amount,
        external_reference: payment.external_reference
      });

      // TODO: Atualizar banco de dados aqui
      if (payment.status === 'approved') {
        console.log('✅ Pagamento aprovado:', payment.external_reference);
      }
    }

    res.json({ success: true });

  } catch (error) {
    console.error('Erro webhook:', error.message);
    res.json({ success: false, error: error.message });
  }
});

// ============================================================================
// 🏥 HEALTH & INFO
// ============================================================================

app.get('/health', (req, res) => {
  res.json({ status: 'ok', version: '2.3', features: ['deliveries', 'payments'] });
});

/**
 * Diagnóstico de configuração (não mostra tokens): qual ambiente cada integração está usando
 * e uma cotação de teste na SuperFrete. Abra no navegador: /api/v1/diagnostico?cep=01153000
 */
app.get('/api/v1/diagnostico', async (req, res) => {
  const cep = (req.query.cep || '01153000').toString();
  const cotacao = await cotarSuperFrete({ cep_destino: cep, weight_kg: 0.3 });
  res.json({
    mercado_pago: {
      token_configurado: Boolean(MP_ACCESS_TOKEN),
      tipo_token: MP_ACCESS_TOKEN ? MP_ACCESS_TOKEN.split('-')[0] : null, // TEST ou APP_USR
      modo: MP_MODO_TESTE ? 'teste (sandbox)' : 'producao',
      frontend_url: FRONTEND_URL,
      notification_url: MP_NOTIFICATION_URL || '(não enviada)'
    },
    superfrete: {
      token_configurado: Boolean(SUPERFRETE_API_KEY),
      base_url: SUPERFRETE_API_BASE,
      cep_origem: CORREIOS_CEP_ORIGEM,
      caixa_padrao_cm: CAIXA_PADRAO,
      cotacao_teste: cotacao.ok
        ? { ok: true, opcoes: cotacao.options }
        : { ok: false, erro: cotacao.erro, status: cotacao.status, detalhe: cotacao.detalhe }
    },
    vercel_env: process.env.VERCEL_ENV || null,
    deploy: process.env.VERCEL_GIT_COMMIT_SHA ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7) : null
  });
});

app.get('/', (req, res) => {
  res.json({ message: 'DC Brand Delivery + Payment API v2.3', status: 'ok' });
});

// ============================================================================
// START
// ============================================================================

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 DC BRAND API v2.3 - Porta ${PORT} - ✅ 4 Serviços Shipping (PAC, SEDEX, JADLOG, LOGGI) + Pagamento`);
});

module.exports = app;
module.exports.montarItensMP = montarItensMP;
module.exports.normalizarItensCheckout = normalizarItensCheckout;