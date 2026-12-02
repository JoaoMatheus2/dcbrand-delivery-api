/**
 * DC BRAND - DELIVERY + PAYMENT API
 * Integração completa: Entregas (Moto Boy + SuperFrete) + Pagamento (Mercado Pago)
 * 
 * Este arquivo combina delivery-api.js + payment-api.js
 * Use como referência ou copie diretamente para seu servidor
 */

const express = require('express');
const axios = require('axios');
const cors = require('cors');
const helmet = require('helmet');
require('dotenv').config();

const app = express();

// ============================================================================
// MIDDLEWARE
// ============================================================================

app.use(helmet());
app.use(express.json());
app.use(cors({
  origin: (process.env.CORS_ORIGIN || '*').split(','),
  credentials: true
}));

// ============================================================================
// CONFIGURAÇÃO
// ============================================================================

// MERCADO PAGO
const MP_ACCESS_TOKEN = process.env.MERCADO_PAGO_ACCESS_TOKEN;
const MP_PUBLIC_KEY = process.env.MERCADO_PAGO_PUBLIC_KEY;
const MP_API_BASE = 'https://api.mercadopago.com'; // Produção
// const MP_API_BASE = 'https://api.sandbox.mercadopago.com'; // Sandbox

// SUPERFRETE
const SUPERFRETE_API_KEY = process.env.SUPERFRETE_API_KEY;
const SUPERFRETE_API_BASE = 'https://api.superfrete.com';

// CORREIOS
const CORREIOS_CEP_ORIGEM = process.env.CORREIOS_CEP_ORIGEM || '50010020';

// BAIRROS RECIFE
const NEIGHBORHOODS = require('./delivery-neighborhoods.json') || [];

// ============================================================================
// 🚚 DELIVERIES - MOTO BOY
// ============================================================================

/**
 * GET /api/v1/deliveries/neighborhoods
 * Retorna lista de 100 bairros de Recife com preços
 */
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

/**
 * GET /api/v1/deliveries/neighborhoods/:id
 * Retorna informações de um bairro específico
 */
app.get('/api/v1/deliveries/neighborhoods/:id', (req, res) => {
  try {
    const { id } = req.params;
    const neighborhood = NEIGHBORHOODS.find(n => n.id == id);
    
    if (!neighborhood) {
      return res.status(404).json({
        success: false,
        error: 'Bairro não encontrado'
      });
    }

    res.json({ success: true, data: neighborhood });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/v1/deliveries/neighborhoods-by-cep
 * Busca bairro pelo CEP usando ViaCEP e retorna bairros disponíveis
 */
app.post('/api/v1/deliveries/neighborhoods-by-cep', async (req, res) => {
  try {
    const { cep } = req.body;

    if (!cep) {
      return res.status(400).json({
        success: false,
        error: 'CEP é obrigatório'
      });
    }

    // Remove hífens do CEP
    const cleanCep = cep.replace(/\D/g, '');

    if (cleanCep.length !== 8) {
      return res.status(400).json({
        success: false,
        error: 'CEP deve ter 8 dígitos'
      });
    }

    try {
      // Consulta ViaCEP
      const response = await axios.get(`https://viacep.com.br/ws/${cleanCep}/json/`);
      
      if (response.data.erro) {
        return res.status(404).json({
          success: false,
          error: 'CEP não encontrado'
        });
      }

      const { bairro, logradouro, localidade, uf } = response.data;

      // Tenta encontrar um bairro similar na nossa lista
      const matchedNeighborhood = NEIGHBORHOODS.find(n => 
        n.name.toLowerCase().includes(bairro.toLowerCase()) ||
        bairro.toLowerCase().includes(n.name.toLowerCase())
      );

      res.json({
        success: true,
        data: {
          cep: cleanCep,
          rua: logradouro,
          bairro: bairro,
          cidade: localidade,
          estado: uf,
          neighborhood_match: matchedNeighborhood || null,
          all_neighborhoods: NEIGHBORHOODS
        }
      });

    } catch (viacepError) {
      console.error('ViaCEP error:', viacepError.message);
      
      // Fallback: retorna lista de bairros
      res.json({
        success: true,
        data: {
          cep: cleanCep,
          warning: 'Não foi possível consultar o CEP. Selecione o bairro na lista.',
          all_neighborhoods: NEIGHBORHOODS
        }
      });
    }

  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/v1/deliveries/calculate-motoboy
 * Calcula taxa de entrega por moto boy (local - Recife)
 */
app.post('/api/v1/deliveries/calculate-motoboy', (req, res) => {
  try {
    const { neighborhood_id, total_value } = req.body;

    if (!neighborhood_id) {
      return res.status(400).json({
        success: false,
        error: 'neighborhood_id é obrigatório'
      });
    }

    const neighborhood = NEIGHBORHOODS.find(n => n.id == neighborhood_id);
    
    if (!neighborhood) {
      return res.status(404).json({
        success: false,
        error: 'Bairro não encontrado'
      });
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

// ============================================================================
// 🚚 DELIVERIES - SUPERFRETE (CORREIOS)
// ============================================================================

/**
 * POST /api/v1/deliveries/calculate-correios
 * Calcula frete via SuperFrete (Correios/Sedex)
 */
app.post('/api/v1/deliveries/calculate-correios', async (req, res) => {
  try {
    const { cep_destino, weight_kg, total_value } = req.body;

    if (!cep_destino || !weight_kg) {
      return res.status(400).json({
        success: false,
        error: 'cep_destino e weight_kg são obrigatórios'
      });
    }

    // Payload SuperFrete (formato correto)
    const superfrete_payload = {
      from: { postal_code: CORREIOS_CEP_ORIGEM },
      to: { postal_code: cep_destino },
      services: '1,2,17,3,31,33',
      // 1 = PAC
      // 2 = SEDEX  
      // 17 = Mini Envios
      // 3 = Jadlog
      // 31 = Loggi
      // 33 = J&T      
      options: {
        own_hand: false,
        receipt: false,
        insurance_value: 0,
        use_insurance_value: false
      },
      package: {
        height: 9,
        width: 27,
        length: 18,
        weight: weight_kg
      }
    };

    console.log('SuperFrete request:', superfrete_payload);

    // Chamar SuperFrete
    const response = await axios.post(
      `${SUPERFRETE_API_BASE}/api/v0/calculator`,
      superfrete_payload,
      {
        headers: {
          'Authorization': `Bearer ${SUPERFRETE_API_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );

    // Extrair primeira opção (Sedex)
    const carriers = response.data.data || [];
    const sedex = carriers.find(c => c.service_code === '04162') || carriers[0];

    const price = sedex ? parseFloat(sedex.price) : 30;

    res.json({
      success: true,
      data: {
        method: 'superfrete',
        service: sedex ? sedex.service_name : 'Sedex (estimado)',
        price: price,
        estimated_days: sedex ? sedex.estimated_days : 3,
        final_total: (total_value || 0) + price
      }
    });

  } catch (error) {
    console.error('SuperFrete error:', error.response?.data || error.message);
    
    // Fallback para modo estimado
    res.json({
      success: true,
      data: {
        method: 'superfrete',
        service: 'Sedex (estimado)',
        price: 30, // Valor padrão estimado
        estimated_days: 3,
        final_total: (total_value || 0) + 30,
        warning: 'Usando valor estimado. Confirme com operador.'
      }
    });
  }
});

// ============================================================================
// 🚚 DELIVERIES - QUOTE UNIFICADO
// ============================================================================

/**
 * POST /api/v1/deliveries/quote
 * Endpoint unificado para cálculo de frete (RECOMENDADO)
 * 
 * Suporta:
 * - Moto Boy (type: "motoboy")
 * - Correios/SuperFrete (type: "correios")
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
        return res.status(400).json({
          success: false,
          error: 'neighborhood_id é obrigatório para motoboy'
        });
      }

      const neighborhood = NEIGHBORHOODS.find(n => n.id == neighborhood_id);
      if (!neighborhood) {
        return res.status(404).json({
          success: false,
          error: 'Bairro não encontrado'
        });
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
        return res.status(400).json({
          success: false,
          error: 'cep_destino e weight_kg são obrigatórios para correios'
        });
      }

      // Chamar SuperFrete com TODAS as transportadoras
      const superfrete_payload = {
        from: { postal_code: CORREIOS_CEP_ORIGEM },
        to: { postal_code: cep_destino },
        services: '1,2,17,3,31,33',
        options: { own_hand: false, receipt: false, insurance_value: 0, use_insurance_value: false },
        package: { height: 9, width: 27, length: 18, weight: weight_kg }
      };

      try {
        const response = await axios.post(
          `${SUPERFRETE_API_BASE}/api/v0/calculator`,
          superfrete_payload,
          {
            headers: {
              'Authorization': `Bearer ${SUPERFRETE_API_KEY}`,
              'Content-Type': 'application/json'
            }
          }
        );

        // ✅ RETORNA TODAS AS OPÇÕES, NÃO SÓ UMA
        const carriers = response.data || [];
        
        const options = carriers.map(c => ({
          service_id: c.id,
          service_name: c.name,
          price: parseFloat(c.price),
          estimated_days: c.delivery_time
        }));

        return res.json({
          success: true,
          options
        });

      } catch (error) {
        console.error('SuperFrete error:', error.message);
        
        // Fallback com valores estimados
        return res.json({
          success: true,
          options: [
            { service_id: 2, service_name: 'SEDEX (estimado)', price: 30, estimated_days: 1 },
            { service_id: 1, service_name: 'PAC (estimado)', price: 15, estimated_days: 5 }
          ]
        });
      }
    }

    return res.status(400).json({
      success: false,
      error: 'type inválido'
    });

  } catch (error) {
    console.error('Erro no quote:', error.message);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// ============================================================================
// 💳 PAYMENTS - MERCADO PAGO
// ============================================================================

/**
 * POST /api/v1/payments/create-preference
 * Cria preferência de pagamento (checkout)
 */
app.post('/api/v1/payments/create-preference', async (req, res) => {
  try {
    const {
      order_id,
      customer_name,
      customer_email,
      customer_phone,
      items,
      subtotal,
      delivery_fee,
      card_tax,
      total
    } = req.body;

    if (!customer_email || !items || !total) {
      return res.status(400).json({
        success: false,
        error: 'Campos obrigatórios: customer_email, items, total'
      });
    }

    const mp_items = items.map(item => ({
      title: item.name || 'Produto DC Brand',
      quantity: item.quantity || 1,
      unit_price: item.price || 0,
      picture_url: item.picture_url || 'https://dcbrand.lovable.app/logo.png'
    }));

    if (card_tax && card_tax > 0) {
      mp_items.push({
        title: 'Taxa de Cartão',
        quantity: 1,
        unit_price: card_tax
      });
    }

    const preference = {
      items: mp_items,
      payer: {
        name: customer_name || 'Cliente',
        email: customer_email,
        phone: {
          area_code: '85',
          number: customer_phone?.replace(/\D/g, '').slice(-9) || '0000000000'
        }
      },
      back_urls: {
        success: 'https://dcbrand.lovable.app/checkout/success',
        failure: 'https://dcbrand.lovable.app/checkout/failure',
        pending: 'https://dcbrand.lovable.app/checkout/pending'
      },
      auto_return: 'approved',
      external_reference: order_id || `order-${Date.now()}`,
      notification_url: 'https://dcbrand-delivery-api-hl25.vercel.app/api/v1/payments/webhook',
      statement_descriptor: 'DC BRAND BELEZA',
      metadata: {
        delivery_fee: delivery_fee || 0,
        subtotal: subtotal || 0,
        total: total
      }
    };

    console.log('Criando preferência Mercado Pago:', preference);

    const response = await axios.post(
      `${MP_API_BASE}/checkout/preferences`,
      preference,
      {
        headers: {
          'Authorization': `Bearer ${MP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const preference_data = response.data;

    res.json({
      success: true,
      data: {
        preference_id: preference_data.id,
        checkout_url: preference_data.init_point,
        sandbox_checkout_url: preference_data.sandbox_init_point,
        total: total,
        order_id: order_id
      }
    });

  } catch (error) {
    console.error('Erro Mercado Pago:', error.response?.data || error.message);
    res.status(500).json({
      success: false,
      error: 'Erro ao processar pagamento',
      details: error.response?.data?.message || error.message
    });
  }
});

/**
 * POST /api/v1/payments/webhook
 * Webhook para notificações de pagamento
 */
app.post('/api/v1/payments/webhook', async (req, res) => {
  try {
    const { type, data } = req.query;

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

/**
 * GET /api/v1/payments/status/:preference_id
 * Consulta status de um pagamento
 */
app.get('/api/v1/payments/status/:preference_id', async (req, res) => {
  try {
    const { preference_id } = req.params;

    const response = await axios.get(
      `${MP_API_BASE}/checkout/preferences/${preference_id}`,
      {
        headers: { 'Authorization': `Bearer ${MP_ACCESS_TOKEN}` }
      }
    );

    const preference = response.data;

    res.json({
      success: true,
      data: {
        preference_id: preference.id,
        status: preference.payments_status || 'pending',
        total: preference.total_amount,
        paid_amount: preference.paid_amount || 0,
        external_reference: preference.external_reference
      }
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Erro ao consultar status'
    });
  }
});

// ============================================================================
// 🏥 HEALTH & INFO
// ============================================================================

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date(),
    version: '2.0',
    features: ['deliveries', 'payments']
  });
});

app.get('/api/v1/deliveries/health', (req, res) => {
  res.json({
    status: 'ok',
    superfrete: SUPERFRETE_API_KEY ? 'configured' : 'not configured'
  });
});

app.get('/api/v1/payments/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date(),
    mercado_pago: MP_ACCESS_TOKEN ? 'connected' : 'not configured'
  });
});

// ============================================================================
// ERROR HANDLER
// ============================================================================

app.use((err, req, res, next) => {
  console.error('Erro não tratado:', err);
  res.status(500).json({
    success: false,
    error: 'Erro interno do servidor'
  });
});

// ============================================================================
// START
// ============================================================================

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`
🚀 DC BRAND DELIVERY + PAYMENT API
🏃 Rodando em http://localhost:${PORT}

✅ Entregas: Moto Boy + SuperFrete
✅ Pagamento: Mercado Pago ${MP_ACCESS_TOKEN ? '✔️' : '❌'}
✅ CORS: ${process.env.CORS_ORIGIN || '*'}

Endpoints:
  🚚 GET  /api/v1/deliveries/neighborhoods
  🚚 POST /api/v1/deliveries/neighborhoods-by-cep
  🚚 POST /api/v1/deliveries/quote
  💳 POST /api/v1/payments/create-preference
  💳 POST /api/v1/payments/webhook
  💳 GET  /api/v1/payments/health
  `);
});

module.exports = app;