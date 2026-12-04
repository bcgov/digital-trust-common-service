import { PresentationExchangeState } from '../enums/exchange-state.enum';

// Agent-agnostic presentation exchange record. Revealed attributes and
// predicates exist only once the backend has verified the proof, and are
// never self-attested.
export type PresentationExchange = PresentationExchangeFields &
  (
    | {
        readonly state: PresentationExchangeState.Verified;
        readonly verified: true;
        readonly revealedAttributes: readonly {
          readonly referent: string;
          readonly name: string;
          readonly value: string;
        }[];
        readonly predicates: readonly {
          readonly referent: string;
          readonly name: string;
          readonly pType: string;
          readonly pValue: number;
          readonly satisfied: boolean;
        }[];
      }
    | {
        readonly state: PresentationExchangeState.Abandoned;
        readonly error?: string;
      }
    | {
        readonly state: Exclude<
          PresentationExchangeState,
          | PresentationExchangeState.Verified
          | PresentationExchangeState.Abandoned
        >;
      }
  );

interface PresentationExchangeFields {
  readonly id: string;
  // Backend agent's exchange id, for correlation.
  readonly externalId?: string;
  readonly connectionId?: string;
  // ISO-8601 timestamps.
  readonly createdAt: string;
  readonly updatedAt: string;
}
