export interface UploadFileResult {
  readonly fileUrl: string;
  readonly key: string;
  readonly sizeBytes: number;
}

export interface IStorageProvider {
  readonly providerName: string;
  uploadFile(
    key: string,
    data: Uint8Array,
    contentType: string,
  ): Promise<UploadFileResult>;
  getSignedDownloadUrl(key: string, expiresInSeconds: number): Promise<string>;
  deleteFile(key: string): Promise<boolean>;
}
