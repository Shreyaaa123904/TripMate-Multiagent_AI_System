"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Calendar,
  Check,
  Edit3,
  Loader2,
  MapPin,
  Plus,
  Trash2,
  Wallet,
  X,
} from "lucide-react";

import { useAuth } from "@/components/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  createTrip,
  deleteTrip,
  listTrips,
  renameTrip,
} from "@/lib/api";
import type { TripRecord, TripStatus } from "@/types/tripmate";

const STATUS_BADGE: Record<
  TripStatus,
  { label: string; variant: "secondary" | "warning" | "success" | "destructive" }
> = {
  draft: { label: "Draft", variant: "secondary" },
  awaiting_approval: { label: "Awaiting Approval", variant: "warning" },
  finalized: { label: "Finalized", variant: "success" },
  blocked: { label: "Blocked", variant: "destructive" },
};

export default function DashboardPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [loadingTrips, setLoadingTrips] = useState(true);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingTripId, setEditingTripId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTrips = useCallback(async () => {
    setLoadingTrips(true);
    setError(null);
    try {
      const items = await listTrips();
      setTrips(items);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/login");
        return;
      }
      setError(
        err instanceof ApiError ? err.message : "Failed to load saved trips."
      );
    } finally {
      setLoadingTrips(false);
    }
  }, [router]);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login");
      return;
    }
    if (!authLoading && user) {
      void loadTrips();
    }
  }, [authLoading, user, router, loadTrips]);

  async function handleCreateTrip(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const created = await createTrip(newTitle.trim() || "Untitled Trip");
      setNewTitle("");
      setTrips((prev) => [created, ...prev]);
      router.push(`/trips/${created.id}`);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not create trip."
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleRenameTrip(tripId: string) {
    const cleaned = editingTitle.trim();
    if (!cleaned) {
      setError("Trip title cannot be empty.");
      return;
    }
    setSavingRename(true);
    setError(null);
    try {
      const updated = await renameTrip(tripId, cleaned);
      setTrips((prev) => prev.map((t) => (t.id === tripId ? updated : t)));
      setEditingTripId(null);
      setEditingTitle("");
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not rename trip."
      );
    } finally {
      setSavingRename(false);
    }
  }

  async function handleDeleteTrip(tripId: string) {
    setError(null);
    try {
      await deleteTrip(tripId);
      setTrips((prev) => prev.filter((t) => t.id !== tripId));
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not delete trip."
      );
    }
  }

  if (authLoading || (!user && loadingTrips)) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Loading your workspace...
      </div>
    );
  }

  if (!user) return null;

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-white">
            Welcome, {user.name}
          </h1>
          <p className="mt-1 text-slate-400">
            Manage your saved itineraries and pending Human-in-the-Loop reviews.
          </p>
        </div>

        <form
          onSubmit={handleCreateTrip}
          className="flex w-full max-w-md gap-2"
        >
          <Input
            placeholder="New trip title (e.g. Kyoto Autumn)"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <Button type="submit" disabled={creating}>
            {creating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            New Trip
          </Button>
        </form>
      </div>

      {error && (
        <div className="mt-6 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {loadingTrips ? (
        <div className="mt-12 flex items-center justify-center text-slate-400">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" />
          Loading trips...
        </div>
      ) : trips.length === 0 ? (
        <Card className="mt-8 border-dashed border-slate-700/80 bg-slate-900/40">
          <CardHeader className="text-center">
            <CardTitle>No saved trips yet</CardTitle>
            <CardDescription>
              Create your first trip above to start planning with TripMate AI.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {trips.map((trip) => {
            const badge = STATUS_BADGE[trip.status] ?? STATUS_BADGE.draft;
            return (
              <Card key={trip.id} className="flex flex-col justify-between">
                <CardHeader>
                  <div className="flex items-start justify-between gap-2">
                    {editingTripId === trip.id ? (
                      <div className="flex w-full items-center gap-1.5">
                        <Input
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          className="h-8 text-sm"
                          maxLength={160}
                          disabled={savingRename}
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleRenameTrip(trip.id);
                            } else if (e.key === "Escape") {
                              setEditingTripId(null);
                            }
                          }}
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={savingRename}
                          onClick={() => void handleRenameTrip(trip.id)}
                          aria-label="Save trip title"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={savingRename}
                          onClick={() => setEditingTripId(null)}
                          aria-label="Cancel rename"
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <Link
                          href={`/trips/${trip.id}`}
                          className="min-w-0 flex-1 hover:text-blue-400"
                        >
                          <CardTitle className="line-clamp-1 text-lg transition-colors hover:text-blue-300">
                            {trip.title}
                          </CardTitle>
                        </Link>
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                      </>
                    )}
                  </div>
                  <CardDescription className="pt-1 text-xs text-slate-500">
                    Updated {new Date(trip.updated_at).toLocaleDateString()}
                  </CardDescription>
                </CardHeader>

                <CardContent className="space-y-2 text-sm text-slate-300">
                  <div className="flex items-center gap-2">
                    <MapPin className="h-4 w-4 text-blue-400" />
                    <span>{trip.destination || "Destination not set"}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-violet-400" />
                    <span>
                      {trip.duration_days
                        ? `${trip.duration_days} days`
                        : "Duration flexible"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Wallet className="h-4 w-4 text-emerald-400" />
                    <span>{trip.budget_display || "Budget not set"}</span>
                  </div>
                </CardContent>

                <CardFooter className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-4">
                  <Button size="sm" asChild>
                    <Link href={`/trips/${trip.id}`}>
                      Open Workspace
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditingTripId(trip.id);
                        setEditingTitle(trip.title);
                      }}
                      aria-label={`Rename ${trip.title}`}
                    >
                      <Edit3 className="h-4 w-4 text-slate-400" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDeleteTrip(trip.id)}
                      aria-label={`Delete ${trip.title}`}
                    >
                      <Trash2 className="h-4 w-4 text-red-400" />
                    </Button>
                  </div>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
