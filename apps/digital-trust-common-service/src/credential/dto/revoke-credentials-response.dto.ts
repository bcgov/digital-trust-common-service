export type RevokeCredentialResultStatus =
  'marked_for_revocation' | 'pending' | 'failed';

export interface RevokeCredentialErrorData {
  code: string;
  message: string;
}

export interface RevokeCredentialResultData {
  credential_id: string;
  status: RevokeCredentialResultStatus;
  operation_id?: string;
  error?: RevokeCredentialErrorData;
}
