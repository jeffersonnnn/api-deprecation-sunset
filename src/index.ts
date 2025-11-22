export {
  definePolicy,
  compilePath,
  daysUntilSunset,
  getPolicyPhase,
  PolicyRegistry,
  PolicyValidationError,
} from './policy';
export type {
  DateInput,
  DeprecationPolicy,
  DeprecationPolicyInput,
  HttpMethod,
  MatchRequest,
  PolicyPhase,
  RouteMatcher,
} from './policy';

export {
  buildDeprecationHeaders,
  buildLinks,
  formatDeprecationValue,
  formatHttpDate,
  formatLink,
  formatStructuredDate,
  mergeLinkHeader,
} from './headers';
export type {
  DeprecationHeaderFormat,
  DeprecationHeaders,
  HeaderOptions,
  LinkEntry,
} from './headers';
