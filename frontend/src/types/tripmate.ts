export interface User {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  user: User;
}

export type TripStatus = "draft" | "awaiting_approval" | "finalized" | "blocked";

export interface TripConstraints {
  destination?: string;
  origin?: string;
  duration?: string;
  budget?: string;
  travel_style?: string;
  special_preferences?: string[];
}

export interface TripLocation {
  raw_text?: string | null;
  granularity: "unknown" | "country" | "city" | "airport";
  country?: string | null;
  city?: string | null;
  airport_iata?: string | null;
}

export interface TripDates {
  departure_date?: string | null;
  return_date?: string | null;
  duration_days?: number | null;
}

export interface TravellerCounts {
  adults?: number | null;
  children?: number | null;
  infants?: number | null;
  rooms?: number | null;
  ambiguous_text?: string | null;
}

export interface StructuredTripState {
  operation?: string;
  origin?: TripLocation | null;
  destination?: TripLocation | null;
  dates?: TripDates | null;
  travellers?: TravellerCounts | null;
  budget_amount?: number | string | null;
  budget_currency?: string | null;
  budget_currency_raw?: string | null;
  budget_currency_ambiguous?: boolean;
  preferences?: string[];
}

export interface TripRecord {
  id: string;
  user_id: string;
  thread_id: string;
  title: string;
  destination: string;
  origin: string;
  duration_days: number | null;
  budget_display: string;
  status: TripStatus;
  last_answer: string;
  structured_trip_state: StructuredTripState;
  trip_constraints: TripConstraints;
  created_at: string;
  updated_at: string;
}

export interface TravelResult {
  success?: boolean;
  trip?: TripRecord;
  thread_id: string;
  answer: string;
  requires_approval: boolean;
  approval_request: string;
  flight_results: string;
  hotel_results: string;
  weather_results: string;
  budget_results: string;
  itinerary: string;
  selected_agents: string[];
  trip_constraints: TripConstraints;
  supervisor_reasoning: string;
  guardrail_allowed: boolean;
  guardrail_reason: string;
  approved: boolean | null;
  human_feedback: string;
  llm_calls: number;
  structured_trip_state: StructuredTripState | null;
  structured_trip_clarifications: string[];
  structured_trip_extraction_error: string;
  structured_trip_provenance: Record<string, string>;
  structured_trip_last_operation: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface HydratedTripResponse {
  trip: TripRecord;
  state: TravelResult | null;
  messages: ChatMessage[];
}
