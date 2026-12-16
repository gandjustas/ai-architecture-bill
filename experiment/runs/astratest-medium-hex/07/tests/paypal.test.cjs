const test = require('node:test')
const assert = require('node:assert/strict')
const { PayPalGateway } = require('../dist/payments/infrastructure/paypal')

test('PayPal получает сумму и валюту при списании и возврате', async () => {
  const amounts = []
  const gateway = new PayPalGateway({
    async capture(request) { amounts.push(request.amount); return {status:'COMPLETED'} },
    async refundCapture(request) {
      assert.equal(request.noteToPayer,'Дублирующий заказ')
      amounts.push(request.amount)
      return {refundId:'refund-1'}
    }
  })
  const money = {minorUnits:7, currency:'EUR'}
  await gateway.charge('order-1', money, 'approval')
  await gateway.refund('order-1', money, 'Дублирующий заказ')
  assert.deepEqual(amounts, [{currency:'EUR',value:'0.07'}, {currency:'EUR',value:'0.07'}])
})
