export const URL_DECODERS = Symbol('URL_DECODERS');

export abstract class UrlDecoder<T = unknown> {
  public abstract supports(url: URL): boolean;

  public abstract decode(url: URL): T;
}
