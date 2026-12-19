// The gateway gate: a typed refusal for a capability the provider does not
// offer, or a provider call that failed. Routes map it to an HTTP response;
// the core never imports a route helper.

export class BillingGateError extends Error {
  code: string
  status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'BillingGateError'
    this.code = code
    this.status = status
  }
}
