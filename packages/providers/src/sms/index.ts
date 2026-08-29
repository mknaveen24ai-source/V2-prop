export interface SendSmsParams {
  readonly toPhoneNumber: string;
  readonly message: string;
}

export interface ISmsProvider {
  readonly providerName: string;
  sendSms(params: SendSmsParams): Promise<{ messageSid: string }>;
}
