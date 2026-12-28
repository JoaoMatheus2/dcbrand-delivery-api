// Testes da normalização/reparo dos itens do pedido.
// Rodar: node --test tests/itensPedido.test.js
//
// Regressão: a loja recebia o pedido sem saber o que foi comprado, porque o site
// manda os itens com outros nomes de campo (name/price/color) e o banco só guarda
// productName/finalPrice/variantName.

const test = require('node:test');
const assert = require('node:assert');
const {
  normalizarItens, itensDoCorpo, apenasProdutos,
  itensCompletos, repararItens, resumoItens
} = require('../admin-api/src/services/itensPedido');

test('item do site (name/price/color) vira item do banco (productName/finalPrice/variantName)', () => {
  const [item] = normalizarItens([
    { id: '50576', name: 'Gloss KIKO Milano', color: '33', quantity: 2, price: 134.90 }
  ]);
  assert.strictEqual(item.productId, '50576');
  assert.strictEqual(item.productName, 'Gloss KIKO Milano');
  assert.strictEqual(item.variantName, '33');
  assert.strictEqual(item.quantity, 2);
  assert.strictEqual(item.finalPrice, 134.90);
});

test('aceita title/unit_price (formato Mercado Pago) e descarta frete/taxa', () => {
  const itens = apenasProdutos(normalizarItens([
    { title: 'Gloss KIKO Milano - 33', quantity: 1, unit_price: 134.90 },
    { title: 'Frete (PAC)', quantity: 1, unit_price: 19.90 },
    { title: 'Taxa de Cartão', quantity: 1, unit_price: 3.37 }
  ]));
  assert.strictEqual(itens.length, 1);
  assert.strictEqual(itens[0].productName, 'Gloss KIKO Milano - 33');
  assert.strictEqual(itens[0].finalPrice, 134.90);
});

test('item genérico com subtotal não conta como produto identificado', () => {
  const itens = normalizarItens([{ name: 'Produtos DC Brand', quantity: 1, price: 500 }]);
  assert.strictEqual(itens[0].productName, undefined);
  assert.strictEqual(itensCompletos(itens), false);
  assert.strictEqual(resumoItens(itens), '');
});

test('carrinho pode vir em cart/cart_items', () => {
  const itens = itensDoCorpo({ cart: [{ productName: 'Batom', variantName: 'Vermelho', finalPrice: 49.9, quantity: 1 }] });
  assert.strictEqual(itens[0].productName, 'Batom');
  assert.strictEqual(itens[0].variantName, 'Vermelho');
});

test('repara pedido gravado sem nome usando os itens do pagamento', () => {
  const gravados = [{ quantity: 1, price: 134.90, finalPrice: 134.90 }]; // nome se perdeu
  const doPagamento = [{ name: 'Gloss KIKO Milano', variant_name: 'Cor 33', quantity: 1, price: 134.90 }];
  const { itens, mudou } = repararItens(gravados, doPagamento);
  assert.strictEqual(mudou, true);
  assert.strictEqual(itens[0].productName, 'Gloss KIKO Milano');
  assert.strictEqual(itens[0].variantName, 'Cor 33');
  assert.strictEqual(resumoItens(itens), '1x Gloss KIKO Milano (Cor 33)');
});

test('reparo não apaga itens que já estão certos', () => {
  const gravados = [{ productName: 'Batom', variantName: 'Vermelho', quantity: 1, finalPrice: 49.9 }];
  const { itens, mudou } = repararItens(gravados, [{ name: 'Produtos DC Brand', quantity: 1, price: 49.9 }]);
  assert.strictEqual(mudou, false);
  assert.strictEqual(itens[0].productName, 'Batom');
});
