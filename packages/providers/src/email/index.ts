export interface SendEmailParams {
  readonly to: string;
  readonly subject: string;
  readonly htmlBody: string;
  readonly textBody?: string;
}

export interface IEmailProvider {
  readonly providerName: string;
  sendEmail(params: SendEmailParams): Promise<{ messageId: string }>;
}
