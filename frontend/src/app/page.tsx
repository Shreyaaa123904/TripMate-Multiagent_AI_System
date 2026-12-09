"use client";

import Link from "next/link";
import {
  ArrowRight,
  CloudSun,
  Hotel,
  MapPinned,
  Plane,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";

import { useAuth } from "@/components/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const AGENTS = [
  {
    icon: Plane,
    title: "Flight Specialist",
    description:
      "Resolves origin and destination IATA airports, live AviationStack routes, and booking timing guidance.",
  },
  {
    icon: Hotel,
    title: "Hotel & Neighborhood Finder",
    description:
      "Discovers vetted stays via Tavily MCP and maps recommended properties right alongside your itinerary.",
  },
  {
    icon: CloudSun,
    title: "Weather & Packing Advisor",
    description:
      "Fetches live conditions and multi-interval forecasts via the Weather MCP server before you pack.",
  },
  {
    icon: Wallet,
    title: "Budget Feasibility Analyst",
    description:
      "Breaks down flights, lodging, food, and transit against your currency and target budget.",
  },
  {
    icon: ShieldCheck,
    title: "Human-in-the-Loop Approval",
    description:
      "Review every draft day-by-day, request revisions in plain English, and approve before finalizing.",
  },
  {
    icon: MapPinned,
    title: "Interactive Trip Map",
    description:
      "Pinpoints attractions, dining, markets, and hotels on OpenStreetMap with day-by-day filtering.",
  },
];

export default function LandingPage() {
  const { user, isLoading } = useAuth();

  return (
    <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8 lg:py-20">
      <section className="mx-auto max-w-3xl text-center">
        <Badge className="mb-6 px-4 py-1.5 text-xs uppercase tracking-wider">
          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
          LangGraph Multi-Agent Travel Platform
        </Badge>

        <h1 className="bg-gradient-to-br from-white via-blue-100 to-violet-300 bg-clip-text text-4xl font-extrabold tracking-tight text-transparent sm:text-6xl">
          Plan, Review, and Adapt Every Trip with AI Specialists
        </h1>

        <p className="mt-6 text-lg leading-relaxed text-slate-300">
          TripMate AI orchestrates dedicated flight, hotel, weather, budget, and
          itinerary agents with PostgreSQL memory and Human-in-the-Loop approval
          so every itinerary matches your real constraints.
        </p>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
          {!isLoading && user ? (
            <Button size="lg" asChild>
              <Link href="/dashboard">
                Go to Your Dashboard
                <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
          ) : (
            <>
              <Button size="lg" asChild>
                <Link href="/register">
                  Start Planning Free
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <Link href="/login">Sign In</Link>
              </Button>
            </>
          )}
        </div>
      </section>

      <section className="mt-16 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {AGENTS.map((item) => {
          const Icon = item.icon;
          return (
            <Card key={item.title} className="border-slate-800/90 bg-slate-900/65">
              <CardHeader>
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-blue-500/25 bg-blue-500/10 text-blue-400">
                  <Icon className="h-5 w-5" />
                </div>
                <CardTitle className="text-lg">{item.title}</CardTitle>
                <CardDescription className="pt-1 leading-relaxed text-slate-400">
                  {item.description}
                </CardDescription>
              </CardHeader>
            </Card>
          );
        })}
      </section>
    </div>
  );
}
