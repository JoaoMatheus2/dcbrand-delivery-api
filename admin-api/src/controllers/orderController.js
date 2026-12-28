const Order = require('../models/Order');
const Product = require('../models/Product');
const { normalizarEndereco, criarEnvio } = require('../services/superFrete');
const { itensDoCorpo, normalizarItens, itensCompletos, resumoItens } = require('../services/itensPedido');

// Cria ou completa o pedido enviado pelo site (chave = id do pedido da loja)
async function upsertPedidoDoSite(body, req) {
  const ref = body.externalReference || body.external_reference || body.order_id || body.orderId;
  if (!ref) throw new Error('Informe o id do pedido da loja (externalReference ou order_id) — o mesmo enviado ao Mercado Pago');
  if (!body.customer?.email || !body.customer?.name) throw new Error('customer.name e customer.email são obrigatórios');

  // Normaliza os itens: o site pode mandar name/title/price/color etc., e o banco
  // só guarda productName/variantName/finalPrice. Sem isso o nome do produto se
  // perdia e a loja recebia o pedido sem saber o que foi comprado.
  const itens = itensDoCorpo(body);

  console.log(`[upsertPedidoDoSite] Recebido pedido ${ref}: ${itens.length} item(ns)` +
    (resumoItens(itens) ? ` — ${resumoItens(itens)}` : ' — SEM NOME DE PRODUTO'));

  if (!itens.length) {
    console.error(`[upsertPedidoDoSite] ERRO: items é obrigatório. Recebido:`, body.items);
    throw new Error('items é obrigatório — o carrinho não pode estar vazio');
  }
  if (!itensCompletos(itens)) {
    // Não bloqueia a venda, mas deixa o problema visível no log: o checkout precisa
    // enviar o nome (e a variação) de cada produto, não um item genérico com o subtotal.
    console.warn(`[upsertPedidoDoSite] ATENÇÃO: pedido ${ref} chegou sem nome de produto em algum item. ` +
      'Confira o payload do checkout (items[].name/productName).');
  }

  const pk = body.shippingPackage || body.shipping_package;
  const dados = {
    customer: body.customer,
    items: itens,
    shippingAddress: normalizarEndereco(body.shippingAddress || body.shipping_address),
    subtotal: Number(body.subtotal || 0),
    shipping: Number(body.shipping ?? body.delivery_fee ?? 0),
    discount: Number(body.discount || 0),
    total: Number(body.total || 0),
    shipping_method: body.shippingMethod || body.shipping_method || body.delivery_method || 'moto_boy',
    shipping_service_id: Number(body.shippingServiceId || body.shipping_service_id) || undefined,
    shipping_service_name: body.shippingServiceName || body.shipping_service_name || undefined,
    shipping_package: pk && (pk.weight || pk.height) ? {
      height: Number(pk.height) || undefined, width: Number(pk.width) || undefined,
      length: Number(pk.length) || undefined, weight: Number(pk.weight) || undefined
    } : undefined,
    notes: body.notes,
    source: body.source || 'website'
  };
  // não apaga o que o aviso do Mercado Pago já gravou com campos que o site não mandou
  Object.keys(dados).forEach(k => dados[k] === undefined && delete dados[k]);

  let order = await Order.findOne({ externalReference: String(ref) });
  if (order) {
    // um reenvio com itens genéricos/sem nome não apaga os itens bons já gravados
    const itensAtuais = normalizarItens(order.items?.map(i => i.toObject?.() || i));
    if (itensCompletos(itensAtuais) && !itensCompletos(dados.items)) delete dados.items;
    Object.assign(order, dados);
    if (dados.items) order.items = dados.items;
  } else {
    console.log(`[upsertPedidoDoSite] Criando novo pedido ${ref}`);
    order = new Order({
      ...dados,
      orderId: String(ref),
      externalReference: String(ref),
      status: 'pending',
      paymentStatus: 'pending',
      payment: { method: body.payment?.method, installments: body.payment?.installments || 1,
                 mpPreferenceId: body.payment?.mpPreferenceId || body.preference_id },
      ipAddress: req?.ip,
      userAgent: req?.headers?.['user-agent']
    });
  }
  await order.save();
  console.log(`[upsertPedidoDoSite] ✅ Pedido ${ref} salvo com sucesso. Items:`, order.items?.length || 0);
  return order;
}

class OrderController {

  // 📊 Listar pedidos com filtros
  async listOrders(req, res) {
    try {
      const {
        page = 1,
        limit = 20,
        status,
        paymentStatus,
        searchEmail,
        searchName,
        sortBy = '-createdAt',
        fromDate,
        toDate
      } = req.query;

      const filter = {};

      if (status) filter.status = status;
      if (paymentStatus) filter.paymentStatus = paymentStatus;

      if (searchEmail) filter['customer.email'] = { $regex: searchEmail, $options: 'i' };
      if (searchName) filter['customer.name'] = { $regex: searchName, $options: 'i' };

      if (fromDate || toDate) {
        filter.createdAt = {};
        if (fromDate) filter.createdAt.$gte = new Date(fromDate);
        if (toDate) filter.createdAt.$lte = new Date(toDate);
      }

      const skip = (page - 1) * limit;

      const orders = await Order.find(filter)
        .sort(sortBy)
        .skip(skip)
        .limit(parseInt(limit))
        .lean();

      const total = await Order.countDocuments(filter);

      res.json({
        orders,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total,
          pages: Math.ceil(total / limit)
        }
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  // 📋 Obter detalhes do pedido
  async getOrder(req, res) {
    try {
      const { id } = req.params;
      const order = await Order.findById(id).populate('items.productId');

      if (!order) return res.status(404).json({ error: 'Pedido não encontrado' });

      res.json(order);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  // ✏️ Atualizar status do pedido
  async updateOrderStatus(req, res) {
    try {
      const { id } = req.params;
      const { status, adminNotes } = req.body;

      const order = await Order.findByIdAndUpdate(
        id,
        { status, adminNotes, ...(status === 'cancelled' && { cancelledAt: new Date() }) },
        { new: true }
      );

      res.json({ message: 'Pedido atualizado', order });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  // 💾 Criar/atualizar pedido vindo do site (ou manual).
  // Usa o id do pedido da loja (externalReference / order_id) como chave: mandar o mesmo
  // pedido de novo atualiza em vez de duplicar. Status de pagamento NÃO é aceito daqui —
  // só o aviso do Mercado Pago aprova um pedido.
  async createOrder(req, res) {
    try {
      const order = await upsertPedidoDoSite(req.body, req);
      res.status(201).json({ message: 'Pedido registrado', order });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  }

  // 🔄 Busca no Mercado Pago os pagamentos dos últimos dias e registra os que faltam
  async syncMercadoPago(req, res) {
    try {
      const dias = Math.min(Number(req.query.dias || req.body?.dias || 7), 90);
      const { sincronizar } = require('../services/mercadoPagoPedidos');
      const { info, resultados } = await sincronizar(dias);
      res.json({ dias, ...info, processados: resultados.length, resultados });
    } catch (error) {
      res.status(500).json({ error: error.response?.data?.message || error.message });
    }
  }

  // 📦 Cria (ou tenta de novo) a etiqueta na SuperFrete para um pedido pago.
  // Body opcional para completar o que faltar: { shippingAddress, shipping_service_id, shipping_package, cpf, pagar }
  async criarEnvioSuperFrete(req, res) {
    try {
      const order = await Order.findById(req.params.id);
      if (!order) return res.status(404).json({ error: 'Pedido não encontrado' });
      if (order.paymentStatus !== 'approved') {
        return res.status(400).json({ error: 'O pagamento deste pedido não está aprovado' });
      }
      const b = req.body || {};
      const end = normalizarEndereco(b.shippingAddress || b.shipping_address);
      if (end) order.shippingAddress = { ...(order.shippingAddress?.toObject?.() || order.shippingAddress || {}), ...end };
      if (b.shipping_service_id || b.shippingServiceId) order.shipping_service_id = Number(b.shipping_service_id || b.shippingServiceId);
      const pk = b.shipping_package || b.shippingPackage;
      if (pk) order.shipping_package = pk;
      order.customer = order.customer || {};
      if (b.cpf) order.customer.cpf = String(b.cpf);
      if (b.name) order.customer.name = String(b.name).trim();
      if (b.email) order.customer.email = String(b.email).trim();
      if (b.phone) order.customer.phone = String(b.phone);

      try {
        const envio = await criarEnvio(order, { pagar: b.pagar });
        await order.save();
        res.json({ message: envio.jaExistia ? 'Etiqueta já existia' : 'Etiqueta criada na SuperFrete', envio, order });
      } catch (e) {
        order.shipping_error = e.message;
        await order.save();
        res.status(400).json({ error: e.message });
      }
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  // 🛠️ Corrige dados de um pedido (ex.: pedido criado pelo aviso do Mercado Pago sem produto vinculado).
  // Não mexe em pagamento nem estoque.
  async corrigirPedido(req, res) {
    try {
      const order = await Order.findById(req.params.id);
      if (!order) return res.status(404).json({ error: 'Pedido não encontrado' });
      const b = req.body || {};

      if (Array.isArray(b.items)) {
        // aceita name/title/price/color etc., não só os nomes do banco
        normalizarItens(b.items).forEach((novo, i) => {
          const item = order.items[i];
          if (!item) return;
          for (const k of ['productId', 'variantId', 'productName', 'variantName', 'image', 'price', 'finalPrice', 'quantity']) {
            if (novo[k] !== undefined) item[k] = novo[k];
          }
        });
      }
      for (const k of ['shipping_method', 'shipping_service_name', 'shipping_tracking', 'shipping_status', 'adminNotes', 'notes']) {
        if (b[k] !== undefined) order[k] = b[k];
      }
      if (b.shipping_service_id !== undefined) order.shipping_service_id = Number(b.shipping_service_id) || undefined;
      if (b.shipping !== undefined) order.shipping = Number(b.shipping) || 0;

      await order.save();
      res.json({ message: 'Pedido atualizado', order });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  }

  // 🔄 Atualiza o status das etiquetas consultando a SuperFrete (conciliação; cobre avisos perdidos)
  async syncSuperFrete(req, res) {
    try {
      const { consultarEnvio, aplicarStatusEnvio } = require('../services/superFrete');
      const pedidos = await Order.find({
        shipping_id: { $exists: true, $ne: null },
        shipping_status: { $nin: ['delivered', 'cancelled'] }
      }).limit(200);
      const resultados = [];
      for (const order of pedidos) {
        try {
          const info = await consultarEnvio(order.shipping_id);
          const antes = order.shipping_status;
          aplicarStatusEnvio(order, info);
          await order.save();
          resultados.push({ pedido: order.externalReference, etiqueta: order.shipping_id, antes,
                            agora: order.shipping_status, rastreio: order.shipping_tracking || null });
        } catch (e) {
          resultados.push({ pedido: order.externalReference, etiqueta: order.shipping_id,
                            erro: e.response?.data?.message || e.message });
        }
      }
      res.json({ verificados: resultados.length, resultados });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  // 🔔 Cadastra na SuperFrete o aviso de mudanças das etiquetas (fazer uma vez)
  async configurarWebhookSuperFrete(req, res) {
    try {
      const { criarWebhookApp } = require('../services/superFrete');
      const url = req.body?.url || `https://${req.headers.host}/api/superfrete/webhook`;
      const app = await criarWebhookApp(url);
      res.json({
        message: 'Aviso cadastrado. Copie o secret_token para SUPERFRETE_WEBHOOK_SECRET no Vercel e faça Redeploy (ele só aparece agora).',
        id: app.id, url: app.url, events: app.events, secret_token: app.secret_token
      });
    } catch (error) {
      res.status(error.response?.status || 500).json({ error: error.response?.data || error.message });
    }
  }

  // 📊 Dashboard - Estatísticas
  async getDashboardStats(req, res) {
    try {
      const { fromDate, toDate } = req.query;

      const dateFilter = {};
      if (fromDate || toDate) {
        dateFilter.createdAt = {};
        if (fromDate) dateFilter.createdAt.$gte = new Date(fromDate);
        if (toDate) dateFilter.createdAt.$lte = new Date(toDate);
      }

      // Total de vendas
      const totalOrders = await Order.countDocuments(dateFilter);

      // Revenue
      const revenueData = await Order.aggregate([
        { $match: { ...dateFilter, status: { $ne: 'cancelled' } } },
        { $group: { _id: null, total: { $sum: '$total' } } }
      ]);

      const revenue = revenueData[0]?.total || 0;

      // Pedidos por status
      const ordersByStatus = await Order.aggregate([
        { $match: dateFilter },
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ]);

      // Pagamentos por método
      const paymentMethods = await Order.aggregate([
        { $match: dateFilter },
        { $group: { _id: '$payment.method', count: { $sum: 1 } } }
      ]);

      // Últimos 7 dias
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const dailySales = await Order.aggregate([
        {
          $match: {
            createdAt: { $gte: sevenDaysAgo },
            status: { $ne: 'cancelled' }
          }
        },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 },
            revenue: { $sum: '$total' }
          }
        },
        { $sort: { _id: 1 } }
      ]);

      res.json({
        totalOrders,
        revenue,
        ordersByStatus,
        paymentMethods,
        dailySales
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  // 🔄 Cancelar pedido
  async cancelOrder(req, res) {
    try {
      const { id } = req.params;
      const { reason } = req.body;

      const order = await Order.findByIdAndUpdate(
        id,
        {
          status: 'cancelled',
          cancelledAt: new Date(),
          adminNotes: reason
        },
        { new: true }
      );

      // TODO: Reembolsar no Mercado Pago
      // TODO: Devolver estoque

      res.json({ message: 'Pedido cancelado', order });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  // 🔍 NOVO: Listar pedidos por email (SEM AUTH - para o Lovable recuperar pedidos)
  async listOrdersByEmail(req, res) {
    try {
      const email = String(req.query.email || '').trim().toLowerCase();
      if (!email) {
        return res.status(400).json({ success: false, error: 'Informe o e-mail do cliente (?email=)' });
      }

      console.log(`[listOrdersByEmail] Buscando pedidos do e-mail: ${email}`);

      const orders = await Order.find({ 'customer.email': { $regex: `^${email}$`, $options: 'i' } })
        .sort({ createdAt: -1 })
        .select('externalReference orderId customer status paymentStatus items total createdAt')
        .lean();

      res.json({ success: true, count: orders.length, orders });
    } catch (error) {
      console.error('[listOrdersByEmail] Erro:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }

  // ✏️ NOVO: Atualizar items de um pedido (SEM AUTH - para o Lovable corrigir pedidos sem items)
  async updateOrderItems(req, res) {
    try {
      const { orderId } = req.params;
      const { items } = req.body;

      if (!items || !Array.isArray(items) || !items.length) {
        return res.status(400).json({
          success: false,
          error: 'items é obrigatório e não pode estar vazio'
        });
      }

      console.log(`[updateOrderItems] Atualizando items do pedido ${orderId}:`, items.length);

      const order = await Order.findOne({ $or: [
        { externalReference: String(orderId) },
        { _id: orderId }
      ]});

      if (!order) {
        return res.status(404).json({ success: false, error: 'Pedido não encontrado' });
      }

      order.items = normalizarItens(items);
      await order.save();

      console.log(`[updateOrderItems] ✅ Pedido ${orderId} atualizado: ${resumoItens(order.items) || 'sem nome de produto'}`);

      res.json({
        success: true,
        message: `Pedido atualizado com ${items.length} items`,
        order_id: order.externalReference,
        items_count: order.items.length
      });
    } catch (error) {
      console.error('[updateOrderItems] Erro:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
}

const controller = new OrderController();
controller.upsertPedidoDoSite = upsertPedidoDoSite;
module.exports = controller;