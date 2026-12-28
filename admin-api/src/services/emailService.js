// admin-api/src/services/emailService.js
// E-mails do pedido. O aviso à loja precisa dizer O QUE foi comprado (produto,
// variação, quantidade e preço) — é com ele que a loja separa e entrega o pedido.
//
// Importante: falha de envio LANÇA erro (não é engolida aqui), para quem chama só
// marcar "e-mails enviados" quando o envio realmente saiu e tentar de novo depois.

const nodemailer = require('nodemailer');
const { normalizarItens, apenasProdutos, itemCompleto, resumoItens } = require('./itensPedido');

// Configurar transporte
let transporter;

if (process.env.SENDGRID_API_KEY) {
  // SendGrid (produção)
  transporter = nodemailer.createTransport({
    host: 'smtp.sendgrid.net',
    port: 587,
    auth: {
      user: 'apikey',
      pass: process.env.SENDGRID_API_KEY
    }
  });
} else {
  // Gmail (desenvolvimento)
  transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    }
  });
}

const escapar = v => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const reais = v => `R$ ${(Number(v) || 0).toLocaleString('pt-BR', {
  minimumFractionDigits: 2, maximumFractionDigits: 2
})}`;

// Itens do pedido já normalizados (aceita pedidos antigos gravados com outros campos)
function itensDoPedido(order) {
  const brutos = (order.items || []).map(i => i.toObject?.() || i);
  return apenasProdutos(normalizarItens(brutos));
}

function linhasItensHtml(itens) {
  if (!itens.length || !itens.some(itemCompleto)) {
    return `<tr><td colspan="4" style="padding: 8px; color: #B91C1C;">
      ⚠️ Os itens deste pedido não vieram do site. Confira o pedido no painel do
      Mercado Pago antes de separar/entregar.</td></tr>`;
  }
  return itens.map(item => {
    const unitario = Number(item.finalPrice ?? item.price) || 0;
    const qtd = Number(item.quantity) || 1;
    return `
        <tr>
          <td style="padding: 8px; border-bottom: 1px solid #eee;">
            ${item.image ? `<img src="${escapar(item.image)}" alt="" width="48" height="48"
              style="object-fit: cover; border-radius: 6px; vertical-align: middle; margin-right: 8px;">` : ''}
            <strong>${escapar(item.productName || 'Produto (nome não informado)')}</strong>
            ${item.variantName ? `<br/><span style="color: #666;">Variação: ${escapar(item.variantName)}</span>` : ''}
          </td>
          <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">${qtd}x</td>
          <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: right;">${reais(unitario)}</td>
          <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: right;">
            <strong>${reais(unitario * qtd)}</strong>
          </td>
        </tr>`;
  }).join('');
}

function tabelaItensHtml(itens) {
  return `
              <table>
                <thead>
                  <tr style="background: #f0f0f0;">
                    <th style="padding: 8px; text-align: left;">Produto</th>
                    <th style="padding: 8px; text-align: center;">Qtd</th>
                    <th style="padding: 8px; text-align: right;">Preço</th>
                    <th style="padding: 8px; text-align: right;">Total</th>
                  </tr>
                </thead>
                <tbody>${linhasItensHtml(itens)}
                </tbody>
              </table>`;
}

function itensTexto(itens) {
  if (!itens.length || !itens.some(itemCompleto)) {
    return 'ATENÇÃO: os itens deste pedido não vieram do site. Confira no painel do Mercado Pago.';
  }
  return itens.map(item => {
    const unitario = Number(item.finalPrice ?? item.price) || 0;
    const qtd = Number(item.quantity) || 1;
    return `- ${qtd}x ${item.productName || 'Produto (nome não informado)'}` +
      `${item.variantName ? ` (${item.variantName})` : ''} — ${reais(unitario)} cada, total ${reais(unitario * qtd)}`;
  }).join('\n');
}

class EmailService {

  // 📧 Email ao Admin - Nova Venda (com os itens comprados)
  async sendSaleNotificationToAdmin(order, { corrigido = false } = {}) {
    if (!process.env.ADMIN_EMAIL) {
      throw new Error('ADMIN_EMAIL não configurado na admin-api: a loja não recebe o aviso de nova venda');
    }
    const itens = itensDoPedido(order);
    const resumo = resumoItens(itens);
    const numeroPedido = order.externalReference || order.orderId || 'N/A';

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: Arial, sans-serif; background: #f5f5f5; }
          .container { max-width: 600px; margin: 0 auto; background: #fff; padding: 20px; border-radius: 8px; }
          .header { background: linear-gradient(135deg, #FF2D6F 0%, #000 100%); color: #fff; padding: 20px; text-align: center; border-radius: 8px; }
          .header h1 { margin: 0; font-size: 24px; }
          .content { padding: 20px 0; }
          .section { margin-bottom: 20px; }
          .section h2 { color: #333; font-size: 16px; margin: 10px 0; }
          table { width: 100%; border-collapse: collapse; }
          .values { background: #f9f9f9; padding: 15px; border-radius: 6px; }
          .values div { display: flex; justify-content: space-between; padding: 5px 0; }
          .total { font-size: 18px; font-weight: bold; color: #FF2D6F; border-top: 2px solid #FF2D6F; padding-top: 10px; }
          .footer { text-align: center; color: #999; font-size: 12px; margin-top: 20px; padding-top: 20px; border-top: 1px solid #eee; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>🎉 ${corrigido ? 'Itens do pedido (aviso corrigido)' : 'Nova Venda!'}</h1>
            <p>Pedido #${escapar(numeroPedido)}</p>
          </div>

          <div class="content">
            ${corrigido ? `<p>Este é o aviso corrigido do pedido acima, agora com os itens que foram comprados.</p>` : ''}
            <div class="section">
              <h2>📦 O que foi comprado</h2>
              ${tabelaItensHtml(itens)}
            </div>

            <div class="section">
              <h2>👤 Cliente</h2>
              <p>
                <strong>${escapar(order.customer?.name || 'N/A')}</strong><br/>
                ${escapar(order.customer?.email || 'N/A')}<br/>
                ${escapar(order.customer?.phone || 'Sem telefone')}
              </p>
            </div>

            <div class="section">
              <div class="values">
                <div>
                  <span>Subtotal:</span>
                  <strong>${reais(order.subtotal)}</strong>
                </div>
                ${order.shipping > 0 ? `
                <div>
                  <span>Frete (${escapar(order.shipping_service_name || order.shipping_method || 'entrega')}):</span>
                  <strong>${reais(order.shipping)}</strong>
                </div>
                ` : ''}
                ${order.discount > 0 ? `
                <div style="color: #10B981;">
                  <span>Desconto:</span>
                  <strong>-${reais(order.discount)}</strong>
                </div>
                ` : ''}
                <div class="total">
                  <span>Total:</span>
                  <strong>${reais(order.total)}</strong>
                </div>
              </div>
            </div>

            <div class="section">
              <h2>📍 Endereço de Entrega</h2>
              <p style="color: #666;">
                ${escapar(order.shippingAddress?.street || 'N/A')}, ${escapar(order.shippingAddress?.number || 'N/A')}<br/>
                ${order.shippingAddress?.complement ? escapar(order.shippingAddress.complement) + '<br/>' : ''}
                ${escapar(order.shippingAddress?.neighborhood || 'N/A')} - ${escapar(order.shippingAddress?.city || 'N/A')}, ${escapar(order.shippingAddress?.state || 'N/A')}<br/>
                ${escapar(order.shippingAddress?.zipCode || 'N/A')}
              </p>
            </div>
          </div>

          <div class="footer">
            <p>© 2026 ${escapar(process.env.SHOP_NAME || 'DC Brand')}. Não responda este email.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    const text = [
      corrigido ? 'Itens do pedido (aviso corrigido)' : 'Nova venda!',
      `Pedido #${numeroPedido}`,
      '',
      'O que foi comprado:',
      itensTexto(itens),
      '',
      `Cliente: ${order.customer?.name || 'N/A'} (${order.customer?.email || 'N/A'}, ${order.customer?.phone || 'sem telefone'})`,
      `Subtotal: ${reais(order.subtotal)}`,
      order.shipping > 0 ? `Frete: ${reais(order.shipping)}` : null,
      order.discount > 0 ? `Desconto: -${reais(order.discount)}` : null,
      `Total: ${reais(order.total)}`,
      '',
      `Entrega: ${order.shippingAddress?.street || 'N/A'}, ${order.shippingAddress?.number || 'N/A'} - ` +
        `${order.shippingAddress?.neighborhood || 'N/A'}, ${order.shippingAddress?.city || 'N/A'}/${order.shippingAddress?.state || 'N/A'} ` +
        `CEP ${order.shippingAddress?.zipCode || 'N/A'}`
    ].filter(l => l !== null).join('\n');

    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to: process.env.ADMIN_EMAIL,
      subject: `${corrigido ? '📦 Itens do pedido' : '🎉 Nova Venda'}${resumo ? `: ${resumo}` : ''} — Pedido #${String(numeroPedido).substring(0, 20)}`,
      html,
      text
    });
    console.log(`✅ Email de nova venda enviado ao admin (${resumo || 'sem itens'})`);
  }

  // 📧 Email ao Cliente - Confirmação de Compra (também com os itens)
  async sendOrderConfirmationToCustomer(order) {
    if (!order.customer?.email) throw new Error('Pedido sem e-mail do cliente para confirmação');
    const itens = itensDoPedido(order);
    const numeroPedido = order.externalReference || order.orderId || 'N/A';
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: Arial, sans-serif; background: #f5f5f5; }
          .container { max-width: 600px; margin: 0 auto; background: #fff; padding: 20px; border-radius: 8px; }
          .header { background: linear-gradient(135deg, #FF2D6F 0%, #000 100%); color: #fff; padding: 20px; text-align: center; border-radius: 8px; }
          .header h1 { margin: 0; font-size: 24px; }
          .content { padding: 20px 0; }
          .status-box { background: #10B98120; border-left: 4px solid #10B981; padding: 15px; border-radius: 4px; margin: 15px 0; }
          .status-box h3 { margin: 0 0 5px 0; color: #10B981; }
          table { width: 100%; border-collapse: collapse; }
          .footer { text-align: center; color: #999; font-size: 12px; margin-top: 20px; padding-top: 20px; border-top: 1px solid #eee; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>✅ Compra Confirmada!</h1>
          </div>

          <div class="content">
            <p>Oi <strong>${escapar(order.customer?.name || 'Cliente')}</strong>,</p>
            <p>Sua compra foi processada com sucesso! 🎉</p>

            <div class="status-box">
              <h3>Número do Pedido</h3>
              <p style="font-size: 18px; font-weight: bold; margin: 5px 0;">
                #${escapar(numeroPedido)}
              </p>
            </div>

            <h3>O que você comprou</h3>
            ${tabelaItensHtml(itens)}

            <h3>Resumo</h3>
            <p><strong>Total:</strong> ${reais(order.total)}</p>
            <p><strong>Entrega em:</strong> ${escapar(order.shippingAddress?.city || 'N/A')}, ${escapar(order.shippingAddress?.state || 'N/A')}</p>

            <p style="color: #666; margin-top: 20px;">
              Você receberá um email quando seu pedido for enviado! 📦
            </p>

            <div style="background: #f9f9f9; padding: 15px; border-radius: 6px; margin: 20px 0;">
              <p><strong>Dúvidas?</strong></p>
              <p style="color: #666; margin: 5px 0;">
                Email: support@dcbrand.com<br/>
                WhatsApp: (81) 99999-9999
              </p>
            </div>
          </div>

          <div class="footer">
            <p>© 2026 ${escapar(process.env.SHOP_NAME || 'DC Brand')}. Não responda este email.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    const text = [
      'Compra confirmada!',
      `Pedido #${numeroPedido}`,
      '',
      'O que você comprou:',
      itensTexto(itens),
      '',
      `Total: ${reais(order.total)}`
    ].join('\n');

    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to: order.customer.email,
      subject: `✅ Compra Confirmada - Pedido #${String(numeroPedido).substring(0, 20)}`,
      html,
      text
    });
    console.log(`✅ Email de confirmação enviado para ${order.customer.email}`);
  }

  // 📧 Resumo Diário de Vendas
  async sendDailySalesReport() {
    try {
      const Order = require('../models/Order');

      // Pedidos de hoje
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const orders = await Order.find({
        createdAt: { $gte: today },
        status: { $ne: 'cancelled' }
      });

      if (orders.length === 0) {
        console.log('📊 Nenhuma venda hoje');
        return;
      }
      if (!process.env.ADMIN_EMAIL) {
        console.error('❌ ADMIN_EMAIL não configurado: relatório diário não enviado');
        return;
      }

      const totalRevenue = orders.reduce((sum, o) => sum + (o.total || 0), 0);
      const approvedCount = orders.filter(o => o.paymentStatus === 'approved').length;

      const html = `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: Arial, sans-serif; background: #f5f5f5; }
            .container { max-width: 600px; margin: 0 auto; background: #fff; padding: 20px; border-radius: 8px; }
            .header { background: linear-gradient(135deg, #FF2D6F 0%, #000 100%); color: #fff; padding: 20px; text-align: center; border-radius: 8px; }
            .stats { display: grid; grid-template-columns: 1fr 1fr; gap: 15px; margin: 20px 0; }
            .stat-card { background: #f9f9f9; padding: 15px; border-radius: 8px; text-align: center; }
            .stat-card h3 { margin: 0; font-size: 12px; color: #666; }
            .stat-card .number { font-size: 24px; font-weight: bold; color: #FF2D6F; margin: 10px 0 0 0; }
            table { width: 100%; border-collapse: collapse; font-size: 13px; }
            th { background: #f0f0f0; padding: 8px; text-align: left; font-weight: bold; }
            td { padding: 8px; border-bottom: 1px solid #eee; }
            .footer { text-align: center; color: #999; font-size: 12px; margin-top: 20px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>📊 Relatório Diário</h1>
              <p>${new Date().toLocaleDateString('pt-BR')}</p>
            </div>

            <div class="stats">
              <div class="stat-card">
                <h3>Pedidos</h3>
                <div class="number">${orders.length}</div>
              </div>
              <div class="stat-card">
                <h3>Pagamentos Confirmados</h3>
                <div class="number">${approvedCount}</div>
              </div>
              <div class="stat-card">
                <h3>Revenue</h3>
                <div class="number">${reais(totalRevenue)}</div>
              </div>
              <div class="stat-card">
                <h3>Ticket Médio</h3>
                <div class="number">${reais(totalRevenue / orders.length)}</div>
              </div>
            </div>

            <h3>Últimas Vendas</h3>
            <table>
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Itens</th>
                  <th>Valor</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${orders.slice(-5).map(o => `
                  <tr>
                    <td>${escapar(o.customer?.name || 'N/A')}</td>
                    <td>${escapar(resumoItens(itensDoPedido(o)) || 'itens não informados')}</td>
                    <td>${reais(o.total)}</td>
                    <td>
                      ${o.paymentStatus === 'approved' ? '✅' : '⏳'}
                      ${escapar(o.paymentStatus)}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>

            <div class="footer">
              <p>© 2026 ${escapar(process.env.SHOP_NAME || 'DC Brand')}.</p>
            </div>
          </div>
        </body>
        </html>
      `;

      await transporter.sendMail({
        from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
        to: process.env.ADMIN_EMAIL,
        subject: `📊 Relatório Diário - ${new Date().toLocaleDateString('pt-BR')} (${orders.length} vendas)`,
        html
      });

      console.log('✅ Relatório diário enviado');
    } catch (error) {
      console.error('❌ Erro ao enviar relatório:', error.message);
    }
  }
}

module.exports = new EmailService();
module.exports.itensDoPedido = itensDoPedido;
module.exports.itensTexto = itensTexto;
