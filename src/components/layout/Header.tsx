import { type RefObject, useEffect, useId, useMemo, useRef } from "react";
import { Select } from "@/components/ui/Select";
import { useNamespace } from "@/stores/namespace";
import { useNamespaces } from "@/hooks/useNamespaces";
import { useTheme } from "@/stores/theme";
import { useAuth } from "@/stores/auth";
import { useBffReadiness } from "@/hooks/useBffHealth";
import { useHealth } from "@/hooks/useMetrics";
import { readinessPresentation } from "@/lib/readiness";
import { namespaceGranted } from "@/lib/namespaceGrants";
import { BrandMark } from "./BrandMark";

interface HeaderProps {
  onToggleSidebar: () => void;
  sidebarOpen?: boolean;
  sidebarToggleRef?: RefObject<HTMLButtonElement | null>;
}

export function Header({
  onToggleSidebar,
  sidebarOpen = false,
  sidebarToggleRef,
}: HeaderProps) {
  const namespaceLabelId = useId();
  const { selectedNamespace, setNamespace } = useNamespace();
  const registry = useNamespaces();
  const { theme, toggleTheme } = useTheme();
  const { logout, principal } = useAuth();
  const readiness = useBffReadiness();

  const { status: connection, label: connectionLabel } = readinessPresentation(readiness);
  const connectionColor = connection === "ready"
    ? "bg-success"
    : connection === "degraded"
      ? "bg-warning"
      : connection === "unavailable"
        ? "bg-danger"
        : "bg-text-muted";

  // A database-less gateway can serve a namespace its registry does not list:
  // a mesh sidecar before Edge v1.2.0 answers `GET /namespaces` with no rows
  // (#827; later releases list the namespace it serves). Its own
  // `/health` names the namespace it serves (the same query the capability
  // model reads, so no extra request), so a registry that was read and is
  // empty offers that one instead of nothing. Grants still apply. A registry
  // never read successfully (loading, or a failed first read) is not an empty
  // registry and offers nothing extra; during a later refetch the last
  // successful list stands, as it does for a non-empty registry.
  const servedNamespace = useHealth().data?.namespace?.active ?? undefined;
  const grants = principal?.namespaces;
  const servedFallback =
    registry.data !== undefined && registry.data.length === 0 && servedNamespace
      && namespaceGranted(grants, servedNamespace)
      ? servedNamespace
      : undefined;
  const namespaceList = useMemo(() => {
    const listed = registry.data ?? [];
    return (servedFallback ? [servedFallback] : listed).filter((ns) => namespaceGranted(grants, ns));
  }, [registry.data, servedFallback, grants]);
  // Only a completed successful list may retire a selection. During loading,
  // failed refreshes, or invalidation after a create, retain the current binding.
  const registryReady = registry.isSuccess && !registry.isFetching;
  // Each served namespace is adopted at most once. It is not a registry: a
  // namespace the operator then enters by hand (Settings → Namespace) stays
  // selected instead of being pulled back to the served one. Remembering every
  // adopted name, not only the last, also stops health snapshots cached under
  // different selections (across a gateway restart) from switching back and
  // forth between their served namespaces.
  const adoptedFallbacks = useRef(new Set<string>());
  useEffect(() => {
    if (!registryReady) return;
    if (servedFallback) {
      if (adoptedFallbacks.current.has(servedFallback)) return;
      adoptedFallbacks.current.add(servedFallback);
      if (selectedNamespace !== servedFallback) setNamespace(servedFallback);
      return;
    }
    if (namespaceList.length > 0 && !namespaceList.includes(selectedNamespace)) {
      setNamespace(namespaceList[0]);
    }
  }, [registryReady, servedFallback, namespaceList, selectedNamespace, setNamespace]);

  const displayOptions = (
    (registryReady && !servedFallback) || namespaceList.includes(selectedNamespace)
      ? namespaceList
      : [selectedNamespace, ...namespaceList]
  ).map((ns) => ({ value: ns, label: ns }));
  const noNamespaces = registryReady && namespaceList.length === 0;

  return (
    <header className="fixed top-0 right-0 left-0 md:left-[var(--sidebar-width)] h-[var(--nav-height)] bg-bg-card border-b border-border z-20 flex items-center justify-between gap-2 px-3 sm:gap-3 sm:px-4">
      {/* Left side */}
      <div className="flex min-w-0 items-center gap-2">
        {/* Hamburger - mobile only */}
        <button
          ref={sidebarToggleRef}
          onClick={onToggleSidebar}
          className="md:hidden p-1 sm:p-1.5 rounded-lg text-text-secondary hover:bg-bg-card-hover hover:text-text-primary transition-colors cursor-pointer"
          aria-label="Toggle sidebar"
          aria-expanded={sidebarOpen}
          aria-controls="mobile-sidebar-dialog"
        >
          <svg
            className="w-5 h-5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"
            />
          </svg>
        </button>
        {/* The sidebar carries the brand on desktop; the mobile bar has room
            for it once the sidebar collapses behind the menu button. */}
        <BrandMark className="md:hidden" />
      </div>

      {/* Right side */}
      <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-4">
        {/* Namespace selector */}
        <div className="flex min-w-0 items-center gap-2">
          <span
            id={namespaceLabelId}
            className="hidden sm:inline text-sm font-semibold text-text-secondary whitespace-nowrap"
          >
            Namespace
          </span>
          <div className="min-w-0 max-w-36 sm:max-w-44 md:max-w-52">
            <Select
              aria-labelledby={namespaceLabelId}
              value={noNamespaces ? "" : selectedNamespace}
              disabled={noNamespaces}
              onValueChange={setNamespace}
              options={displayOptions}
              placeholder={noNamespaces ? "No namespaces available" : "Namespace"}
            />
          </div>
        </div>

        {/* Theme toggle */}
        <button
          onClick={toggleTheme}
          className="shrink-0 p-1 sm:p-1.5 rounded-lg text-text-secondary hover:bg-bg-card-hover hover:text-text-primary transition-colors cursor-pointer"
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
        >
          {theme === "dark" ? (
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />
            </svg>
          ) : (
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z" />
            </svg>
          )}
        </button>

        {/* Connection status indicator */}
        <div
          className="flex shrink-0 items-center gap-2 text-xs text-text-muted"
          title={principal ? `${principal.displayName} · ${principal.role}` : connectionLabel}
        >
          <span className="relative flex h-2.5 w-2.5">
            {connection === "ready" && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-success opacity-50" />
            )}
            <span className={`relative inline-flex rounded-full h-2.5 w-2.5 ${connectionColor}`} />
          </span>
          <span className="hidden sm:inline">{connectionLabel}</span>
        </div>

        {/* Sign out */}
        <button
          onClick={() => void logout()}
          className="shrink-0 p-1 sm:p-1.5 rounded-lg text-text-secondary hover:bg-bg-card-hover hover:text-text-primary transition-colors cursor-pointer"
          aria-label="Sign out"
          title="Sign out"
        >
          <svg
            className="w-5 h-5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9"
            />
          </svg>
        </button>
      </div>
    </header>
  );
}
