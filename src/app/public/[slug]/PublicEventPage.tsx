"use client";

import { type FormEvent, useState } from "react";
import {
  ArrowRight,
  Award,
  CalendarDays,
  CheckCircle2,
  Download,
  FileBadge,
  Loader2,
  MapPin,
  Search,
  ShieldCheck,
  Tag,
} from "lucide-react";

type PublicEvent = {
  name: string;
  slug: string;
  description: string;
  startDate: string;
  endDate: string;
  venue: string;
  city: string;
  organizer: string;
  imageUrl?: string;
};

type CertificateResult = {
  id: string;
  certificateId: string;
  fileName: string;
  generatedAt: string;
  categoryId: string;
  categoryName?: string;
  participantName?: string;
};

type SearchResult = {
  success: boolean;
  message?: string;
  participantName?: string;
  certificates?: CertificateResult[];
};

export default function PublicEventPage({
  event,
}: {
  event: PublicEvent;
}) {
  const [query, setQuery] = useState("");
  const [participantName, setParticipantName] = useState("");
  const [certificates, setCertificates] = useState<CertificateResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [downloadingId, setDownloadingId] = useState("");
  const [downloadedIds, setDownloadedIds] = useState<Record<string, boolean>>(
    {}
  );
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const uniqueCategoryCount = new Set(
    certificates.map((cert) => cert.categoryId).filter(Boolean)
  ).size;

  const formatDate = (value: string) =>
    new Date(value).toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });

  async function handleSearch(eventObject: FormEvent<HTMLFormElement>) {
    eventObject.preventDefault();
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return;

    setSearching(true);
    setError("");
    setNotice("");
    setCertificates([]);
    setParticipantName("");
    setDownloadedIds({});

    try {
      const response = await fetch(
        `/api/public/events/${encodeURIComponent(event.slug)}/certificates/search`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: trimmedQuery,
          }),
        }
      );

      const result = (await response.json()) as SearchResult;

      if (!response.ok || !result.success) {
        throw new Error(result.message || "Unable to find your certificates.");
      }

      setParticipantName(result.participantName || "");
      setCertificates(result.certificates || []);

      if (!result.certificates?.length) {
        setNotice(
          result.message || "No generated certificates are available yet."
        );
      }
    } catch (searchError) {
      setError(
        searchError instanceof Error
          ? searchError.message
          : "Something went wrong. Please try again."
      );
    } finally {
      setSearching(false);
    }
  }

  async function handleDownload(certificate: CertificateResult) {
    setDownloadingId(certificate.id);
    setError("");

    try {
      const response = await fetch(
        `/api/public/events/${encodeURIComponent(event.slug)}/certificates/download`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: query.trim(),
            generatedCertificateId: certificate.id,
          }),
        }
      );

      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as
          | { message?: string }
          | null;

        throw new Error(
          result?.message || "Unable to download the certificate."
        );
      }

      const blob = await response.blob();

      if (!blob.size) {
        throw new Error("The certificate PDF is empty.");
      }

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");

      anchor.href = objectUrl;
      anchor.download = certificate.fileName || "certificate.pdf";

      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      URL.revokeObjectURL(objectUrl);

      setDownloadedIds((prev) => ({
        ...prev,
        [certificate.id]: true,
      }));
    } catch (downloadError) {
      setError(
        downloadError instanceof Error
          ? downloadError.message
          : "Unable to download the certificate."
      );
    } finally {
      setDownloadingId("");
    }
  }

  return (
    <main className="min-h-screen overflow-x-hidden bg-[#fffaf7] text-[#241000]">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-orange-100 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3.5 sm:px-8 sm:py-5">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EA580C] text-white shadow-md shadow-orange-500/20 sm:h-11 sm:w-11 sm:rounded-2xl">
              <Award className="h-5 w-5 sm:h-6 sm:w-6" />
            </div>

            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold tracking-tight">
                Certificate Studio
              </p>
              <p className="truncate text-[9px] font-semibold uppercase tracking-[1.6px] text-orange-600 sm:text-[10px] sm:tracking-[2px]">
                Public Portal
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-100 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 sm:gap-2 sm:px-3 sm:py-1.5 sm:text-xs">
            <ShieldCheck size={14} className="shrink-0" />
            <span className="hidden xs:inline sm:inline">Verified</span>
            <span className="hidden sm:inline">Portal</span>
          </div>
        </div>
      </header>

      {/* Event Hero */}
      <section
        className={`relative isolate overflow-hidden border-b border-orange-100 ${
          event.imageUrl
            ? "bg-[#241000] text-white"
            : "bg-white text-[#241000]"
        }`}
      >
        {event.imageUrl ? (
          <>
            <img
              src={event.imageUrl}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 -z-20 h-full w-full object-cover"
            />
            <div className="absolute inset-0 -z-10 bg-gradient-to-b from-[#180b04]/90 via-[#241000]/85 to-[#241000]/95 sm:bg-gradient-to-r sm:from-[#180b04]/95 sm:via-[#241000]/80 sm:to-[#241000]/40" />
            <div className="absolute inset-0 -z-10 bg-black/25" />
          </>
        ) : (
          <>
            <div className="pointer-events-none absolute -right-24 -top-32 -z-10 h-64 w-64 rounded-full bg-orange-100/70 blur-3xl sm:h-80 sm:w-80" />
            <div className="pointer-events-none absolute -bottom-40 -left-10 -z-10 h-64 w-64 rounded-full bg-amber-100/50 blur-3xl sm:h-80 sm:w-80" />
          </>
        )}

        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-8 sm:py-20 lg:py-24">
          <div className="max-w-3xl">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold sm:gap-2 sm:py-1.5 sm:text-xs ${
                event.imageUrl
                  ? "border-white/25 bg-white/10 text-white backdrop-blur-md"
                  : "border-orange-100 bg-orange-50 text-orange-700"
              }`}
            >
              <Award size={13} className="shrink-0" />
              Official event certificate portal
            </span>

            <h1
              className={`mt-4 text-2xl font-extrabold leading-[1.2] tracking-tight sm:mt-6 sm:text-5xl lg:text-6xl ${
                event.imageUrl ? "text-white" : "text-[#241000]"
              }`}
            >
              {event.name}
            </h1>

            {event.description && (
              <p
                className={`mt-3.5 max-w-2xl text-sm leading-6 sm:mt-5 sm:text-base sm:leading-7 ${
                  event.imageUrl ? "text-white/85" : "text-[#806e63]"
                }`}
              >
                {event.description}
              </p>
            )}

            <div
              className={`mt-5 flex flex-col gap-2.5 text-xs sm:mt-7 sm:flex-row sm:flex-wrap sm:gap-x-6 sm:gap-y-3 sm:text-sm ${
                event.imageUrl ? "text-white/90" : "text-[#806e63]"
              }`}
            >
              <span className="inline-flex items-start gap-2 sm:items-center">
                <CalendarDays
                  size={15}
                  className={`mt-0.5 shrink-0 sm:mt-0 ${
                    event.imageUrl ? "text-orange-300" : "text-orange-600"
                  }`}
                />
                <span>
                  {formatDate(event.startDate)} – {formatDate(event.endDate)}
                </span>
              </span>

              <span className="inline-flex items-start gap-2 sm:items-center">
                <MapPin
                  size={15}
                  className={`mt-0.5 shrink-0 sm:mt-0 ${
                    event.imageUrl ? "text-orange-300" : "text-orange-600"
                  }`}
                />
                <span>
                  {event.venue}, {event.city}
                </span>
              </span>
            </div>

            {event.organizer && (
              <p
                className={`mt-3.5 text-xs ${
                  event.imageUrl ? "text-white/75" : "text-[#a18d81]"
                }`}
              >
                Organized by <span className="font-semibold">{event.organizer}</span>
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Certificate Access */}
      <section className="mx-auto grid max-w-6xl gap-6 px-4 py-8 sm:gap-8 sm:px-8 sm:py-12 lg:grid-cols-[1.05fr_0.95fr] lg:py-16">
        <div className="min-w-0 space-y-5">
          <div className="rounded-2xl border border-orange-100 bg-white p-5 shadow-sm sm:p-8">
            <div>
              <h2 className="text-lg font-extrabold tracking-tight text-[#241000] sm:text-2xl">
                Find your certificate
              </h2>
              <p className="mt-1.5 text-xs leading-5 text-[#806e63] sm:text-sm sm:leading-6">
                Search using the name, mobile number, or email address provided
                during registration.
              </p>
            </div>

            <form onSubmit={handleSearch} className="mt-5 space-y-4 sm:mt-6">
              <div>
                <label
                  htmlFor="participant-lookup"
                  className="mb-2 block text-xs font-bold text-[#49372c]"
                >
                  Participant name, mobile, or email
                </label>

                <div className="flex flex-col gap-3 sm:flex-row">
                  <div className="relative flex-1">
                    <Search
                      size={17}
                      className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#a18d81]"
                    />

                    <input
                      id="participant-lookup"
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      required
                      maxLength={254}
                      placeholder="Name, mobile number, or email"
                      className="h-12 w-full rounded-xl border border-[#eee2da] bg-[#fffaf7] pl-10 pr-4 text-base outline-none transition placeholder:text-[#b4a399] focus:border-orange-400 focus:ring-4 focus:ring-orange-100 sm:pl-11 sm:text-sm"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={searching || !query.trim()}
                    className="inline-flex h-12 w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-[#EA580C] px-6 text-sm font-bold text-white shadow-lg shadow-orange-200 transition hover:bg-[#c94b08] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                  >
                    {searching ? (
                      <>
                        <Loader2 size={17} className="animate-spin" />
                        Searching...
                      </>
                    ) : (
                      <>
                        Search certificates
                        <ArrowRight size={16} />
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>

            <div className="mt-5 flex items-start gap-2.5 rounded-xl bg-[#fffaf7] p-3 text-[11px] leading-5 text-[#8b776b] sm:mt-6">
              <ShieldCheck
                size={15}
                className="mt-0.5 shrink-0 text-emerald-600"
              />
              <span>
                Your details are used only to verify certificate access and are
                never displayed publicly.
              </span>
            </div>
          </div>
        </div>

        {/* Results */}
        <div className="min-w-0">
          <div className="flex h-full flex-col rounded-2xl border border-[#f1e6df] bg-white p-5 shadow-sm sm:min-h-[320px] sm:p-7">
            <div className="flex items-center gap-3 border-b border-[#f5ede8] pb-4 sm:pb-5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-600 sm:h-11 sm:w-11">
                <Award size={20} className="sm:h-[22px] sm:w-[22px]" />
              </div>

              <div className="min-w-0">
                <h3 className="font-bold text-[#241000]">Your certificates</h3>
                <p className="mt-0.5 text-xs text-[#a18d81]">
                  Verified event certificates appear here
                </p>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-100 bg-red-50 p-3.5 text-xs leading-5 text-red-700 sm:mt-5 sm:p-4 sm:text-sm"
              >
                {error}
              </div>
            )}

            {notice && !error && (
              <div className="mt-4 rounded-xl border border-amber-100 bg-amber-50 p-3.5 text-xs leading-5 text-amber-800 sm:mt-5 sm:p-4 sm:text-sm">
                {notice}
              </div>
            )}

            {certificates.length > 0 ? (
              <div className="mt-4 sm:mt-5">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-[#241000]">
                      {participantName
                        ? `Hello, ${participantName}`
                        : "Matching certificates"}
                    </p>

                    <p className="mt-0.5 text-xs text-[#8b776b]">
                      {certificates.length} certificate
                      {certificates.length === 1 ? "" : "s"} available
                      {uniqueCategoryCount > 1
                        ? ` across ${uniqueCategoryCount} categories`
                        : ""}
                    </p>
                  </div>

                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700">
                    <CheckCircle2 size={12} />
                    Verified
                  </span>
                </div>

                <div className="space-y-3">
                  {certificates.map((certificate) => {
                    const isDownloading = downloadingId === certificate.id;
                    const isDownloaded = Boolean(downloadedIds[certificate.id]);

                    return (
                      <div
                        key={certificate.id}
                        className="flex flex-col gap-3.5 rounded-xl border border-[#f1e6df] bg-[#fffaf7]/40 p-4 sm:flex-row sm:items-center sm:justify-between sm:bg-white"
                      >
                        <div className="flex min-w-0 items-start gap-3 sm:items-center">
                          <div
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
                              isDownloaded
                                ? "bg-emerald-50 text-emerald-600"
                                : "bg-orange-50 text-orange-600"
                            }`}
                          >
                            <FileBadge size={19} />
                          </div>

                          <div className="min-w-0 flex-1">
                            <p className="break-words text-sm font-bold leading-snug text-[#241000] sm:truncate">
                              {certificate.fileName}
                            </p>

                            {certificate.categoryName && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-orange-200/80 bg-orange-50 px-2 py-0.5 text-[11px] font-semibold text-orange-700">
                                  <Tag size={11} className="shrink-0" />
                                  <span className="truncate">
                                    {certificate.categoryName}
                                  </span>
                                </span>
                              </div>
                            )}

                            {!participantName && certificate.participantName && (
                              <p className="mt-1 text-xs font-medium text-[#49372c]">
                                {certificate.participantName}
                              </p>
                            )}

                            <p className="mt-1 break-all font-mono text-[11px] text-[#9a877c]">
                              ID: {certificate.certificateId}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleDownload(certificate)}
                          disabled={Boolean(downloadingId)}
                          className={`inline-flex h-10 w-full shrink-0 items-center justify-center gap-2 rounded-xl px-4 text-xs font-bold text-white transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 sm:h-auto sm:w-auto sm:rounded-lg sm:py-2.5 ${
                            isDownloaded
                              ? "bg-emerald-600 hover:bg-emerald-700"
                              : "bg-[#EA580C] hover:bg-[#c94b08]"
                          }`}
                        >
                          {isDownloading ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : isDownloaded ? (
                            <CheckCircle2 size={15} />
                          ) : (
                            <Download size={15} />
                          )}

                          {isDownloading
                            ? "Preparing..."
                            : isDownloaded
                              ? "Downloaded"
                              : "Download PDF"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : !error && !notice ? (
              <div className="flex flex-1 flex-col items-center justify-center py-8 text-center sm:py-12">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#fff5ef] text-orange-500 sm:h-16 sm:w-16">
                  <FileBadge size={26} className="sm:h-[29px] sm:w-[29px]" />
                </div>

                <h4 className="mt-4 text-sm font-bold text-[#49372c] sm:mt-5">
                  Your certificates will appear here
                </h4>

                <p className="mt-1.5 max-w-xs text-xs leading-5 text-[#a18d81] sm:mt-2 sm:leading-6">
                  Enter your name, mobile number, or email address to check
                  whether your event certificates are ready.
                </p>
              </div>
            ) : null}
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-orange-100 bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-2.5 px-4 py-5 text-center text-[11px] text-[#a18d81] sm:flex-row sm:items-center sm:justify-between sm:px-8 sm:py-6 sm:text-left">
          <span>
            © {new Date().getFullYear()} {event.name}. All rights reserved.
          </span>

          <span className="inline-flex items-center justify-center gap-1.5">
            <ShieldCheck size={13} className="text-emerald-600" />
            Powered by Certificate Studio
          </span>
        </div>
      </footer>
    </main>
  );
}
