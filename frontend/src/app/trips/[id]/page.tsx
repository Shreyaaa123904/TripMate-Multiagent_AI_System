"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  CloudSun,
  Copy,
  Edit3,
  Hotel,
  Loader2,
  MapPin,
  MessageSquare,
  Plane,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  User as UserIcon,
  Wallet,
  X,
} from "lucide-react";

import { useAuth } from "@/components/auth-provider";
import { TripMarkdown } from "@/components/trip-markdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  approveTripPlan,
  getTrip,
  renameTrip,
  runTripPlanner,
} from "@/lib/api";
import type {
  ChatMessage,
  TravelResult,
  TripRecord,
  TripStatus,
} from "@/types/tripmate";

const STATUS_BADGE: Record<
  TripStatus,
  { label: string; variant: "secondary" | "warning" | "success" | "destructive" }
> = {
  draft: { label: "Draft", variant: "secondary" },
  awaiting_approval: { label: "Awaiting Approval", variant: "warning" },
  finalized: { label: "Finalized", variant: "success" },
  blocked: { label: "Blocked", variant: "destructive" },
};

const AGENT_META: Record<string, { label: string; icon: React.ElementType }> = {
  flight_agent: { label: "Flight Agent", icon: Plane },
  hotel_agent: { label: "Hotel Agent", icon: Hotel },
  weather_agent: { label: "Weather Agent", icon: CloudSun },
  budget_agent: { label: "Budget Agent", icon: Wallet },
  itinerary_agent: { label: "Itinerary Agent", icon: Calendar },
};

const QUICK_PROMPTS = [
  {
    label: "Japan 7 Days",
    prompt:
      "Plan a complete 7 days Japan trip from Bangladesh including flights, hotels and sightseeing under 2 lakhs.",
  },
  {
    label: "Dubai 5 Days",
    prompt:
      "Plan a 5 days Dubai trip from Dhaka with flights, hotels and sightseeing.",
  },
  {
    label: "Thailand 7 Days",
    prompt:
      "Plan a 7 days Thailand trip from Bangladesh with budget hotels and sightseeing.",
  },
];

type PlanTab = "itinerary" | "flights" | "hotels" | "weather" | "budget";

export default function TripWorkspacePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();
  const tripId = typeof params?.id === "string" ? params.id : "";

  const [trip, setTrip] = useState<TripRecord | null>(null);
  const [aiState, setAiState] = useState<TravelResult | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingTrip, setLoadingTrip] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [promptInput, setPromptInput] = useState("");
  const [feedbackInput, setFeedbackInput] = useState("");
  const [submittingPrompt, setSubmittingPrompt] = useState(false);
  const [submittingApproval, setSubmittingApproval] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);

  const [activeTab, setActiveTab] = useState<PlanTab>("itinerary");
  const [copied, setCopied] = useState(false);

  const isBusy = submittingPrompt || submittingApproval;

  const hydrateTrip = useCallback(async () => {
    if (!tripId) return;
    setLoadingTrip(true);
    setError(null);
    setNotFound(false);
    try {
      const data = await getTrip(tripId);
      setTrip(data.trip);
      setTitleDraft(data.trip.title);
      setAiState(data.state);
      setMessages(data.messages || []);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          router.replace("/login");
          return;
        }
        if (err.status === 404) {
          setNotFound(true);
          return;
        }
        setError(err.message);
      } else {
        setError("Failed to load trip workspace.");
      }
    } finally {
      setLoadingTrip(false);
    }
  }, [tripId, router]);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login");
      return;
    }
    if (!authLoading && user && tripId) {
      void hydrateTrip();
    }
  }, [authLoading, user, tripId, router, hydrateTrip]);

  async function handleSaveTitle(event: React.FormEvent) {
    event.preventDefault();
    const cleaned = titleDraft.trim();
    if (!cleaned || !trip) return;
    setSavingTitle(true);
    setError(null);
    try {
      const updated = await renameTrip(trip.id, cleaned);
      setTrip(updated);
      setTitleDraft(updated.title);
      setEditingTitle(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not rename trip.");
    } finally {
      setSavingTitle(false);
    }
  }

  async function handleSendPrompt(event?: React.FormEvent) {
    event?.preventDefault();
    if (!trip || isBusy) return;

    const message = promptInput.trim();
    if (!message) {
      setError("Please enter a travel request or modification.");
      return;
    }

    setError(null);
    setSubmittingPrompt(true);
    setMessages((prev) => [...prev, { role: "user", content: message }]);
    setPromptInput("");

    try {
      const result = await runTripPlanner(trip.id, message);
      if (result.trip) {
        setTrip(result.trip);
        setTitleDraft(result.trip.title);
      }
      setAiState(result);
      setActiveTab("itinerary");

      const assistantText = result.requires_approval
        ? "Draft itinerary generated and waiting for your review."
        : result.answer || "Travel plan updated.";
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: assistantText },
      ]);
    } catch (err) {
      setMessages((prev) => prev.slice(0, -1));
      setPromptInput(message);
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/login");
        return;
      }
      setError(
        err instanceof ApiError
          ? err.message
          : "Failed to run the multi-agent travel planner."
      );
    } finally {
      setSubmittingPrompt(false);
    }
  }

  async function handleApproval(approved: boolean) {
    if (!trip || isBusy) return;

    const feedback = feedbackInput.trim();
    if (!approved && !feedback) {
      setError("Please enter revision feedback before requesting changes.");
      return;
    }

    setError(null);
    setSubmittingApproval(true);
    try {
      const result = await approveTripPlan(trip.id, approved, feedback);
      if (result.trip) {
        setTrip(result.trip);
        setTitleDraft(result.trip.title);
      }
      setAiState(result);
      setFeedbackInput("");
      setActiveTab("itinerary");

      setMessages((prev) => [
        ...prev,
        ...(approved
          ? [{ role: "user" as const, content: "Approved draft itinerary." }]
          : [{ role: "user" as const, content: `Requested revision: ${feedback}` }]),
        {
          role: "assistant" as const,
          content: approved
            ? "Final comprehensive travel plan generated."
            : "Revised travel plan generated based on your feedback.",
        },
      ]);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/login");
        return;
      }
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not complete approval action."
      );
    } finally {
      setSubmittingApproval(false);
    }
  }

  const displayAnswer = useMemo(() => {
    if (aiState?.requires_approval) {
      return aiState.itinerary || aiState.answer || "";
    }
    return aiState?.answer || trip?.last_answer || "";
  }, [aiState, trip]);

  const tabContent = useMemo(() => {
    switch (activeTab) {
      case "flights":
        return aiState?.flight_results || "";
      case "hotels":
        return aiState?.hotel_results || "";
      case "weather":
        return aiState?.weather_results || "";
      case "budget":
        return aiState?.budget_results || "";
      case "itinerary":
      default:
        return displayAnswer;
    }
  }, [activeTab, aiState, displayAnswer]);

  async function handleCopy() {
    const textToCopy = tabContent || displayAnswer;
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy to clipboard.");
    }
  }

  if (authLoading || loadingTrip) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Loading trip workspace...
      </div>
    );
  }

  if (!user) return null;

  if (notFound || !trip) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card>
          <CardHeader>
            <CardTitle>Trip not found</CardTitle>
            <CardDescription>
              This trip does not exist or belongs to another account.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link href="/dashboard">
                <ArrowLeft className="h-4 w-4" />
                Back to Dashboard
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const statusInfo = STATUS_BADGE[trip.status] ?? STATUS_BADGE.draft;
  const constraints = aiState?.trip_constraints ?? trip.trip_constraints ?? {};
  const clarifications = aiState?.structured_trip_clarifications ?? [];
  const selectedAgents = aiState?.selected_agents ?? [];
  const requiresApproval = Boolean(aiState?.requires_approval);

  const availableTabs: { id: PlanTab; label: string; hasContent: boolean }[] = [
    {
      id: "itinerary",
      label: requiresApproval ? "Draft Itinerary" : "Travel Plan",
      hasContent: Boolean(displayAnswer),
    },
    {
      id: "flights",
      label: "Flights",
      hasContent: Boolean(aiState?.flight_results),
    },
    {
      id: "hotels",
      label: "Hotels",
      hasContent: Boolean(aiState?.hotel_results),
    },
    {
      id: "weather",
      label: "Weather",
      hasContent: Boolean(aiState?.weather_results),
    },
    {
      id: "budget",
      label: "Budget",
      hasContent: Boolean(aiState?.budget_results),
    },
  ];

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Top Bar */}
      <div className="mb-6 flex flex-col gap-4 border-b border-slate-800/80 pb-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-2">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Dashboard
          </Link>

          <div className="flex flex-wrap items-center gap-3">
            {editingTitle ? (
              <form
                onSubmit={handleSaveTitle}
                className="flex flex-wrap items-center gap-2"
              >
                <Input
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="h-9 w-64"
                  maxLength={160}
                  disabled={savingTitle}
                  autoFocus
                />
                <Button type="submit" size="sm" disabled={savingTitle}>
                  {savingTitle ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                  Save
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditingTitle(false);
                    setTitleDraft(trip.title);
                  }}
                >
                  <X className="h-4 w-4" />
                </Button>
              </form>
            ) : (
              <>
                <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
                  {trip.title}
                </h1>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditingTitle(true)}
                  aria-label="Rename trip"
                >
                  <Edit3 className="h-4 w-4" />
                </Button>
              </>
            )}
            <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1">
              <MapPin className="h-3.5 w-3.5 text-blue-400" />
              {trip.origin ? `${trip.origin} → ` : ""}
              {trip.destination || constraints.destination || "Destination TBD"}
            </span>
            <span className="inline-flex items-center gap-1">
              <Calendar className="h-3.5 w-3.5 text-violet-400" />
              {trip.duration_days
                ? `${trip.duration_days} days`
                : constraints.duration || "Flexible duration"}
            </span>
            <span className="inline-flex items-center gap-1">
              <Wallet className="h-3.5 w-3.5 text-emerald-400" />
              {trip.budget_display || constraints.budget || "Budget not set"}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void hydrateTrip()}
            disabled={isBusy}
          >
            <RefreshCw className="h-4 w-4" />
            Refresh State
          </Button>
          {displayAnswer && (
            <Button variant="outline" size="sm" onClick={handleCopy}>
              {copied ? (
                <Check className="h-4 w-4 text-emerald-400" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              {copied ? "Copied" : "Copy"}
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-6 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Main Two-Column Workspace */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Conversational Planner & Adaptive Modification */}
        <div className="space-y-6 lg:col-span-5">
          <Card className="flex flex-col">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <MessageSquare className="h-5 w-5 text-blue-400" />
                AI Trip Assistant
              </CardTitle>
              <CardDescription>
                {requiresApproval
                  ? "Review the draft on the right, or send an update prompt below to adjust constraints."
                  : "Describe your destination, origin, dates, travelers, and budget—or ask for modifications anytime."}
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              {messages.length === 0 ? (
                <div className="space-y-3 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-4">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Try a quick prompt
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {QUICK_PROMPTS.map((item) => (
                      <Button
                        key={item.label}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setPromptInput(item.prompt)}
                      >
                        <Sparkles className="h-3.5 w-3.5 text-blue-400" />
                        {item.label}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
                  {messages.map((msg, idx) => (
                    <div
                      key={idx}
                      className={`flex gap-2.5 rounded-xl p-3 text-sm ${
                        msg.role === "user"
                          ? "border border-blue-500/20 bg-blue-500/10 text-slate-100"
                          : "border border-slate-800 bg-slate-950/60 text-slate-300"
                      }`}
                    >
                      <span className="mt-0.5 shrink-0">
                        {msg.role === "user" ? (
                          <UserIcon className="h-4 w-4 text-blue-400" />
                        ) : (
                          <Bot className="h-4 w-4 text-violet-400" />
                        )}
                      </span>
                      <p className="whitespace-pre-wrap leading-relaxed">
                        {msg.content}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleSendPrompt} className="space-y-3">
                <textarea
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      void handleSendPrompt();
                    }
                  }}
                  rows={4}
                  disabled={isBusy}
                  placeholder={
                    messages.length === 0
                      ? "Plan a 5 days Tokyo trip from Dhaka with flights, hotels, and budget under $1500..."
                      : "Ask for changes (e.g., 'Make it 6 days', 'Switch budget to 2000 EUR', 'Add food market on Day 2')..."
                  }
                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 disabled:opacity-50"
                />

                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-500">
                    Press Ctrl+Enter to send
                  </span>
                  <Button type="submit" disabled={isBusy}>
                    {submittingPrompt ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Running Agents...
                      </>
                    ) : (
                      <>
                        <Send className="h-4 w-4" />
                        {requiresApproval ? "Update Plan" : "Generate Draft"}
                      </>
                    )}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Clarifications & Constraints */}
          {(clarifications.length > 0 ||
            constraints.travel_style ||
            (constraints.special_preferences &&
              constraints.special_preferences.length > 0)) && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Trip Intelligence</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                {constraints.travel_style && (
                  <p className="text-slate-300">
                    <span className="font-semibold text-white">Travellers: </span>
                    {constraints.travel_style}
                  </p>
                )}
                {constraints.special_preferences &&
                  constraints.special_preferences.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {constraints.special_preferences.map((pref) => (
                        <Badge key={pref} variant="secondary">
                          {pref}
                        </Badge>
                      ))}
                    </div>
                  )}
                {clarifications.length > 0 && (
                  <div className="space-y-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="h-4 w-4" />
                      Suggested clarifications
                    </div>
                    <ul className="list-disc space-y-1 pl-4">
                      {clarifications.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        {/* Right: Supervisor Status, HITL Approval, and Plan / Specialist Output */}
        <div className="space-y-6 lg:col-span-7">
          {aiState && (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-blue-400">
                      Supervisor Orchestration
                    </p>
                    <CardTitle className="mt-1 text-lg">
                      Execution Plan
                    </CardTitle>
                  </div>
                  {aiState.guardrail_allowed === false ? (
                    <Badge variant="destructive">
                      <ShieldAlert className="mr-1 h-3.5 w-3.5" />
                      Guardrail Blocked
                    </Badge>
                  ) : (
                    <Badge variant="success">
                      <ShieldCheck className="mr-1 h-3.5 w-3.5" />
                      Guardrail Passed
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {aiState.supervisor_reasoning && (
                  <p className="text-sm text-slate-300">
                    {aiState.supervisor_reasoning}
                  </p>
                )}
                {selectedAgents.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {selectedAgents.map((agent) => {
                      const meta = AGENT_META[agent];
                      const Icon = meta?.icon || Bot;
                      return (
                        <Badge key={agent} variant="default" className="py-1">
                          <Icon className="mr-1.5 h-3.5 w-3.5" />
                          {meta?.label || agent}
                        </Badge>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Human-in-the-Loop Approval Card */}
          {requiresApproval && (
            <Card className="border-amber-500/40 bg-amber-950/20">
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Badge variant="warning">Human-in-the-Loop Review</Badge>
                </div>
                <CardTitle className="mt-2 text-xl">
                  Review Draft Itinerary
                </CardTitle>
                <CardDescription className="text-amber-100/80">
                  {aiState?.approval_request ||
                    "Approve this draft to finalize your comprehensive plan, or provide feedback for revision."}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <textarea
                  value={feedbackInput}
                  onChange={(e) => setFeedbackInput(e.target.value)}
                  rows={3}
                  disabled={isBusy}
                  placeholder="Optional revision feedback (required if revising): e.g. 'Keep hotels under $100/night and add a cultural day trip.'"
                  className="w-full rounded-xl border border-amber-500/30 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/30 disabled:opacity-50"
                />

                <div className="flex flex-wrap gap-3">
                  <Button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleApproval(true)}
                    className="bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500"
                  >
                    {submittingApproval ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    Approve & Generate Final
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() => void handleApproval(false)}
                  >
                    Revise Using Feedback
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Plan & Specialist Outputs */}
          {displayAnswer || aiState ? (
            <Card>
              <CardHeader className="border-b border-slate-800/80 pb-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <CardTitle className="text-xl">
                    {requiresApproval
                      ? "Draft Travel Plan"
                      : "Your AI Travel Plan"}
                  </CardTitle>
                  <div className="flex flex-wrap gap-1.5">
                    {availableTabs.map((tab) => (
                      <Button
                        key={tab.id}
                        type="button"
                        size="sm"
                        variant={activeTab === tab.id ? "secondary" : "ghost"}
                        disabled={!tab.hasContent && tab.id !== "itinerary"}
                        onClick={() => setActiveTab(tab.id)}
                      >
                        {tab.label}
                      </Button>
                    ))}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-6">
                <TripMarkdown content={tabContent} />
              </CardContent>
            </Card>
          ) : (
            <Card className="border-dashed border-slate-800 bg-slate-900/40">
              <CardHeader className="py-12 text-center">
                <CardTitle className="text-lg">
                  Ready to plan {trip.title}
                </CardTitle>
                <CardDescription>
                  Enter your trip details in the AI Trip Assistant on the left to
                  generate flights, hotels, weather, budget analysis, and a
                  day-by-day itinerary.
                </CardDescription>
              </CardHeader>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
