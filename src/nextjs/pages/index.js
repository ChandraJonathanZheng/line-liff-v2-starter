import Head from "next/head";
import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";
import ArchiveCard from "../components/ArchiveCard";
import MenuPreview from "../components/MenuPreview";
import OrderCard from "../components/OrderCard";
import OrderModal from "../components/OrderModal";
import TenantModal from "../components/TenantModal";
import TopTabs from "../components/TopTabs";
import ConfirmDialog from "../components/ui/ConfirmDialog";
import {
  EmptyState,
  ErrorBanner,
  NoticeBanner,
  FriendPrompt,
  OfflineBanner,
  SavingOverlay,
} from "../components/ui/Feedback";
import SkeletonList from "../components/ui/Skeleton";
import Splash from "../components/ui/Splash";
import { compressMenuImage } from "../lib/menuImage";
import {
  emptyOrder,
  formatCurrency,
  groupTotal,
  isRecentlyArchived,
  itemCount,
  orderTotal,
  stockInfo,
} from "../lib/orders";
import {
  localApi,
  pendingLocalTenants,
  removeLocalTenant,
} from "../lib/localStore";

export default function Home({ liff, liffError }) {
  const [tenants, setTenants] = useState([]);
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState(emptyOrder);
  const [orderError, setOrderError] = useState("");
  const [activeTenant, setActiveTenant] = useState(null);
  const [activeOrder, setActiveOrder] = useState(null);
  const [editingTenant, setEditingTenant] = useState(null);
  const [profileName, setProfileName] = useState("");
  const [viewerId, setViewerId] = useState("");
  const [loginState, setLoginState] = useState("loading");
  const [dataState, setDataState] = useState("loading");
  const [isWorking, setIsWorking] = useState(false);
  const [activeTab, setActiveTab] = useState("order");
  const [openArchiveTenantId, setOpenArchiveTenantId] = useState(null);
  const [menuPreview, setMenuPreview] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [lastArchivedTenant, setLastArchivedTenant] = useState(null);
  const [collapsedOrderLists, setCollapsedOrderLists] = useState([]);
  const [offlineMode, setOfflineMode] = useState(false);
  const [showFriendPrompt, setShowFriendPrompt] = useState(false);
  const [splash, setSplash] = useState("showing");
  const [switchingTab, setSwitchingTab] = useState(false);
  const switchTimerRef = useRef(null);
  const offlineRef = useRef(false);
  const profileNameRef = useRef("");
  const syncingRef = useRef(false);
  const dialogRef = useRef(null);
  const lastFocusedElementRef = useRef(null);

  // Wordmark splash: 3 s on the first open of a session. Sign-in and fetching keep running behind it.
  const SPLASH_MS = 3000;
  const SPLASH_FADE_MS = 400;
  useEffect(() => {
    let seen = false;
    try { seen = window.sessionStorage.getItem("splashSeen") === "1"; } catch { /* storage unavailable: show the splash */ }
    if (seen) { setSplash("hidden"); return undefined; }
    const leave = window.setTimeout(() => setSplash("leaving"), SPLASH_MS - SPLASH_FADE_MS);
    // Mark the splash as seen only once it has played: Strict Mode runs this effect twice in development,
    // and marking it up front made the second run skip the splash.
    const hide = window.setTimeout(() => {
      setSplash("hidden");
      try { window.sessionStorage.setItem("splashSeen", "1"); } catch { /* storage unavailable */ }
    }, SPLASH_MS);
    return () => { window.clearTimeout(leave); window.clearTimeout(hide); };
  }, []);

  // Tab data is already in memory; a short skeleton makes the switch read as a page change.
  const TAB_SKELETON_MS = 250;
  const changeTab = useCallback((tab) => {
    setActiveTab(tab);
    setSwitchingTab(true);
    window.clearTimeout(switchTimerRef.current);
    switchTimerRef.current = window.setTimeout(() => setSwitchingTab(false), TAB_SKELETON_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(switchTimerRef.current), []);

  const enableOfflineMode = useCallback(() => {
    if (offlineRef.current) return;
    offlineRef.current = true;
    setOfflineMode(true);
    setError("");
  }, []);

  // Talks to the server only. Errors marked retryable mean LINE or the server is unreachable.
  const serverRequest = useCallback(
    async (method = "GET", body) => {
      const unreachable = (message) =>
        Object.assign(new Error(message), { retryable: true });
      let idToken = null;
      try {
        idToken = liff?.getIDToken();
      } catch {
        /* treated as missing token */
      }
      if (!idToken)
        throw unreachable("Open this app from LINE again and sign in.");
      let response;
      try {
        response = await fetch("/api/app", {
          method,
          headers: {
            Authorization: `Bearer ${idToken}`,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      } catch {
        throw unreachable("Can't reach the server.");
      }
      const payload = await response.json().catch(() => ({}));
      // Expired ID token: LIFF does not refresh it, so log in again once to get a fresh one.
      if (
        response.status === 401 &&
        payload.code === "LINE_AUTH" &&
        liff?.isLoggedIn?.()
      ) {
        if (!window.sessionStorage.getItem("lineReloginAttempted")) {
          window.sessionStorage.setItem("lineReloginAttempted", "1");
          liff.logout();
          liff.login({ redirectUri: window.location.href });
          throw new Error("Your LINE session expired. Signing in again…");
        }
        throw unreachable(payload.error);
      }
      if (response.ok) window.sessionStorage.removeItem("lineReloginAttempted");
      if (response.status >= 500)
        throw unreachable(payload.error || "Server error. Try again.");
      if (!response.ok) throw new Error(payload.error || "Request failed. Try again.");
      return payload;
    },
    [liff],
  );

  // Falls back to on-device storage when LINE or Supabase is unreachable, so rooms and orders still work.
  const api = useCallback(
    async (method = "GET", body) => {
      if (offlineRef.current)
        return localApi(method, body, profileNameRef.current);
      // Only reads and room creation can switch to offline: other actions refer to server records.
      const canFallBack = method === "GET" || body?.action === "tenant.create";
      const fallBack = (reason) => {
        if (!canFallBack) throw reason;
        enableOfflineMode();
        return localApi(method, body, profileNameRef.current);
      };
      try {
        return await serverRequest(method, body);
      } catch (requestError) {
        if (requestError.retryable) return fallBack(requestError);
        throw requestError;
      }
    },
    [serverRequest, enableOfflineMode],
  );

  // Sends rooms saved offline to Supabase, one room per request; a room leaves local storage only after the server accepts it.
  const syncOfflineData = useCallback(async () => {
    const pending = pendingLocalTenants();
    if (syncingRef.current || offlineRef.current || !pending.length)
      return false;
    syncingRef.current = true;
    let synced = 0;
    try {
      for (const tenant of pending) {
        try {
          await serverRequest("POST", { action: "offline.import", tenant });
          removeLocalTenant(tenant.id);
          synced += 1;
        } catch (syncError) {
          if (syncError.retryable) break;
          setError(`Couldn't sync "${tenant.name}": ${syncError.message}`);
        }
      }
    } finally {
      syncingRef.current = false;
    }
    if (synced)
      setNotice(`${synced} offline ${synced === 1 ? "room" : "rooms"} synced to the server.`);
    return synced > 0;
  }, [serverRequest]);

  const loadTenants = useCallback(
    async (silent = false) => {
      if (!silent) setDataState("loading");
      try {
        let data = await api();
        setError("");
        if (await syncOfflineData()) data = await api();
        setTenants(data.tenants || []);
        setViewerId(data.viewerId || "");
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setDataState("ready");
      }
    },
    [api, syncOfflineData],
  );

  // While offline because the server failed, check every 15 s (and when the device comes back online); then sync and leave offline mode.
  useEffect(() => {
    if (!offlineMode || !liff || liffError) return undefined;
    const tryReconnect = async () => {
      if (isWorking) return;
      try {
        await serverRequest("GET");
      } catch {
        return;
      }
      offlineRef.current = false;
      setOfflineMode(false);
      await loadTenants(true);
    };
    const interval = window.setInterval(tryReconnect, 15000);
    window.addEventListener("online", tryReconnect);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", tryReconnect);
    };
  }, [offlineMode, liff, liffError, isWorking, serverRequest, loadTenants]);

  useEffect(() => {
    profileNameRef.current = profileName;
  }, [profileName]);

  // LIFF failed to start (e.g. "channel not found"): run fully on this device.
  useEffect(() => {
    if (!liffError) return;
    enableOfflineMode();
    setProfileName("Guest");
    setLoginState("ready");
    loadTenants();
  }, [liffError, enableOfflineMode, loadTenants]);

  useEffect(() => {
    if (!liff) return;
    if (!liff.isLoggedIn() || !liff.getAccessToken()) {
      liff.login();
      return;
    }
    liff
      .getProfile()
      .then(async (profile) => {
        setProfileName(profile.displayName || "LINE User");
        setLoginState("ready");
        const invite = new URLSearchParams(window.location.search).get(
          "invite",
        );
        try {
          if (invite) {
            await api("POST", { action: "invite.accept", token: invite });
            window.history.replaceState({}, "", window.location.pathname);
            setNotice("You joined the order room. Add your order below.");
          }
          await loadTenants();
        } catch (requestError) {
          setError(requestError.message);
          setDataState("ready");
        }
      })
      .catch(() => {
        setProfileName("LINE User");
        setLoginState("ready");
        loadTenants();
      });
  }, [liff, api, loadTenants]);

  useEffect(() => {
    if (loginState !== "ready") return undefined;
    const refresh = () => {
      if (document.visibilityState === "visible" && !isWorking)
        loadTenants(true);
    };
    const interval = window.setInterval(refresh, 8000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [isWorking, loadTenants, loginState]);

  useEffect(() => {
    try {
      setCollapsedOrderLists(
        JSON.parse(window.localStorage.getItem("collapsedOrderLists") || "[]"),
      );
    } catch {
      /* ignore invalid storage */
    }
  }, []);
  const toggleOrderList = (tenantId) =>
    setCollapsedOrderLists((current) => {
      const next = current.includes(tenantId)
        ? current.filter((id) => id !== tenantId)
        : [...current, tenantId];
      try {
        window.localStorage.setItem(
          "collapsedOrderLists",
          JSON.stringify(next),
        );
      } catch {
        /* storage unavailable */
      }
      return next;
    });

  const updateField = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
  };
  const openOrder = (tenant, order = null) => {
    setActiveTenant(tenant);
    setActiveOrder(order);
    setForm(order ? { ...order } : emptyOrder);
    setOrderError("");
    setModal("order");
    loadTenants(true);
  };
  const openTenant = (tenant = null) => {
    setEditingTenant(tenant);
    setModal("tenant");
  };
  // Read the room from the latest poll so stock in the order modal never goes stale.
  const liveActiveTenant =
    tenants.find((tenant) => tenant.id === activeTenant?.id) || activeTenant;
  const liveActiveOrder = activeOrder
    ? liveActiveTenant?.orders?.find((order) => order.id === activeOrder.id) ||
      null
    : null;
  const activeStock = stockInfo(liveActiveTenant, liveActiveOrder);
  const newOrderBlocked =
    modal === "order" && !activeOrder && activeStock.isFull;

  // The friend prompt waits for the splash and for any other dialog to close.
  const friendPromptOpen =
    showFriendPrompt && !offlineMode && splash === "hidden" && !modal && !menuPreview;

  useEffect(() => {
    if (!modal && !menuPreview && !friendPromptOpen) return undefined;
    lastFocusedElementRef.current = document.activeElement;
    const focusableSelector =
      "button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])";
    const focusDialog = () =>
      dialogRef.current
        ?.querySelector("[autofocus], " + focusableSelector)
        ?.focus();
    const timeout = window.setTimeout(focusDialog, 0);
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        if (menuPreview) setMenuPreview(null);
        else if (modal) setModal(null);
        else dismissFriendPrompt();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [
        ...dialogRef.current.querySelectorAll(focusableSelector),
      ];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("keydown", onKeyDown);
      lastFocusedElementRef.current?.focus?.();
    };
  }, [modal, menuPreview, friendPromptOpen]);

  const saveTenant = async (details) => {
    setIsWorking(true);
    try {
      await api(
        "POST",
        editingTenant
          ? { action: "tenant.rename", tenantId: editingTenant.id, ...details }
          : { action: "tenant.create", ...details },
      );
      setModal(null);
      setNotice(editingTenant ? "Order room updated." : "Order room created.");
      await loadTenants();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsWorking(false);
    }
  };

  const saveOrder = async (event) => {
    event.preventDefault();
    const quantity = Number(form.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      setOrderError("Quantity must be a whole number of at least 1.");
      return;
    }
    if (quantity > activeStock.allowed) {
      setOrderError(
        activeStock.allowed > 0
          ? `Only ${activeStock.allowed} left in this order room.`
          : "This order room is sold out.",
      );
      return;
    }
    setIsWorking(true);
    setOrderError("");
    try {
      await api("POST", {
        action: "order.save",
        tenantId: activeTenant.id,
        order: { ...form, id: activeOrder?.id },
      });
      setModal(null);
      setNotice(
        activeOrder ? "Order updated." : `Order added to ${activeTenant.name}.`,
      );
      await loadTenants();
    } catch (requestError) {
      setOrderError(requestError.message);
      await loadTenants(true);
    } finally {
      setIsWorking(false);
    }
  };

  const togglePaid = async (tenant, order) => {
    setIsWorking(true);
    try {
      await api("POST", {
        action: "order.pay",
        tenantId: tenant.id,
        orderId: order.id,
        isPaid: !order.is_paid,
      });
      await loadTenants(true);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsWorking(false);
    }
  };

  const deleteOrder = async () => {
    setIsWorking(true);
    try {
      await api("POST", {
        action: "order.delete",
        tenantId: activeTenant.id,
        orderId: activeOrder.id,
      });
      setModal(null);
      setNotice("Order deleted.");
      await loadTenants();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsWorking(false);
    }
  };

  const deleteTenant = async () => {
    setIsWorking(true);
    try {
      await api("POST", { action: "tenant.delete", tenantId: activeTenant.id });
      setModal(null);
      setActiveTenant(null);
      await loadTenants();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsWorking(false);
    }
  };

  // LINE delivers invoices only to people who added the Official Account. Ask once per session, and tell the server.
  const officialAccountId = process.env.LINE_OA_BASIC_ID;
  useEffect(() => {
    if (!liff?.getFriendship || liffError || offlineMode || loginState !== "ready") return;
    let cancelled = false;
    liff.getFriendship()
      .then(({ friendFlag }) => {
        if (cancelled) return;
        let dismissed = false;
        try { dismissed = window.sessionStorage.getItem("friendPromptDismissed") === "1"; } catch { /* storage unavailable */ }
        setShowFriendPrompt(!friendFlag && !dismissed && Boolean(officialAccountId));
        serverRequest("POST", { action: "profile.friendship", isFriend: friendFlag }).catch(() => { /* not needed to use the app */ });
      })
      .catch(() => { /* Official Account not linked to this LIFF app yet */ });
    return () => { cancelled = true; };
  }, [liff, liffError, offlineMode, loginState, serverRequest, officialAccountId]);

  const dismissFriendPrompt = () => {
    setShowFriendPrompt(false);
    try { window.sessionStorage.setItem("friendPromptDismissed", "1"); } catch { /* storage unavailable */ }
  };
  const addOfficialAccount = () => {
    liff?.openWindow?.({ url: `https://line.me/R/ti/p/${officialAccountId}`, external: false });
    dismissFriendPrompt();
  };

  const remindUnpaid = async (tenant) => {
    setIsWorking(true);
    try {
      const { sent, failed } = await api("POST", { action: "order.remind", tenantId: tenant.id });
      if (sent) setNotice(`Reminder sent to ${sent} ${sent === 1 ? "person" : "people"}.${failed ? ` ${failed} didn't get it on LINE.` : ""}`);
      else setError("No one got the reminder. They may not have added Order Together on LINE.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsWorking(false);
    }
  };

  const inviteFriends = async (tenant) => {
    setIsWorking(true);
    try {
      const { token } = await api("POST", {
        action: "invite.create",
        tenantId: tenant.id,
      });
      const liffId = process.env.LIFF_ID;
      if (!liffId)
        throw new Error(
          "Invites aren't set up yet. Contact the app owner.",
        );
      const url = `https://liff.line.me/${liffId}?invite=${encodeURIComponent(token)}`;
      if (!liff?.isApiAvailable("shareTargetPicker"))
        throw new Error(
          "Sharing works only in the LINE app.",
        );
      await liff.shareTargetPicker(
        [{ type: "text", text: `Join my ${tenant.name} order room: ${url}` }],
        { isMultiple: true },
      );
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsWorking(false);
    }
  };

  const uploadMenu = async (event, tenant) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setIsWorking(true);
    try {
      await api("POST", {
        action: "menu.upload",
        tenantId: tenant.id,
        image: await compressMenuImage(file),
      });
      setNotice("Menu updated.");
      await loadTenants();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      event.target.value = "";
      setIsWorking(false);
    }
  };

  const archiveOrders = async () => {
    setIsWorking(true);
    try {
      await api("POST", { action: "order.archive", tenantId: activeTenant.id });
      setModal(null);
      setLastArchivedTenant(activeTenant);
      changeTab("archive");
      setNotice(`${activeTenant.name} is closed and has moved to History.`);
      await loadTenants();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsWorking(false);
    }
  };

  const shareCheckoutSummary = async (tenant) => {
    const itemLines = tenant.orders
      .map(
        (order) =>
          `• ${order.quantity}× ${order.menu} — ${formatCurrency(orderTotal(order), tenant.currency_code)}`,
      )
      .join("\n");
    const details = [
      tenant.pickup_notes && `Pickup: ${tenant.pickup_notes}`,
      tenant.payment_notes && `Payment: ${tenant.payment_notes}`,
    ]
      .filter(Boolean)
      .join("\n");
    try {
      if (!liff?.isApiAvailable("shareTargetPicker"))
        throw new Error("Sharing works only in the LINE app.");
      // shareTargetPicker resolves with a result only when the message was sent; cancelling resolves with nothing.
      const result = await liff.shareTargetPicker(
        [
          {
            type: "text",
            text: `Order summary: ${tenant.name}\n${itemCount(tenant.orders)} items · ${formatCurrency(groupTotal(tenant.orders), tenant.currency_code)}\n\n${itemLines}${details ? `\n\n${details}` : ""}`,
          },
        ],
        { isMultiple: true },
      );
      if (result) setNotice("Order summary sent in LINE.");
    } catch (requestError) {
      setError(requestError.message);
    }
  };

  const activeTenants = tenants.filter((tenant) => !tenant.is_archived);
  const historyTenants = tenants.filter(isRecentlyArchived);
  const visibleTenants =
    activeTab === "archive" ? historyTenants : activeTenants;
  const showSkeleton = (dataState === "loading" && !isWorking) || switchingTab;

  return (
    <>
      <Head>
        <title>Order Together</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta httpEquiv="content-language" content="en" />
      </Head>
      <Script
        src="https://www.googletagmanager.com/gtag/js?id=G-NLW42HR5NQ"
        strategy="afterInteractive"
      />
      <Script id="google-analytics" strategy="afterInteractive">{`
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('js', new Date());
      gtag('config', 'G-NLW42HR5NQ');
    `}</Script>
      <TopTabs
        activeTab={activeTab}
        counts={{ order: activeTenants.length, archive: historyTenants.length }}
        onChange={(tab) => tab !== activeTab && changeTab(tab)}
      />
      {splash !== "hidden" && <Splash leaving={splash === "leaving"} />}
      {isWorking && <SavingOverlay />}
      <main className="order-page">
        <div className="tenant-list">
          {offlineMode && <OfflineBanner liffError={liffError} />}
          {loginState === "loading" && !liffError && (
            <p className="liff-notice">Checking LINE sign-in…</p>
          )}
          {error && <ErrorBanner message={error} />}
          {notice && (
            <NoticeBanner
              message={notice}
              onClose={() => setNotice("")}
              action={
                lastArchivedTenant &&
                activeTab === "archive" && (
                  <button
                    onClick={() => shareCheckoutSummary(lastArchivedTenant)}
                  >
                    Share to LINE
                  </button>
                )
              }
            />
          )}
          {showSkeleton && (
            <SkeletonList
              variant={activeTab}
              count={Math.min(Math.max(visibleTenants.length, 1), 3)}
            />
          )}
          {!showSkeleton &&
            dataState === "ready" &&
            !visibleTenants.length &&
            (activeTab === "archive" ? (
              <EmptyState
                title="No history yet"
                text="Order rooms closed in the last 30 days appear here."
              />
            ) : (
              <EmptyState
                title="No active order rooms"
                text="Create an order room, then invite friends to order together."
                actionLabel="Create order room"
                onAction={() => openTenant()}
                actionDisabled={loginState !== "ready"}
              />
            ))}
          {!showSkeleton && visibleTenants.map((tenant, index) =>
            tenant.is_archived ? (
              <ArchiveCard
                key={tenant.id}
                tenant={tenant}
                revealIndex={index}
                open={openArchiveTenantId === tenant.id}
                onToggle={() =>
                  setOpenArchiveTenantId((current) =>
                    current === tenant.id ? null : tenant.id,
                  )
                }
              />
            ) : (
              <OrderCard
                key={tenant.id}
                tenant={tenant}
                revealIndex={index}
                viewerId={viewerId}
                offlineMode={offlineMode}
                canAct={loginState === "ready"}
                listCollapsed={collapsedOrderLists.includes(tenant.id)}
                onToggleList={() => toggleOrderList(tenant.id)}
                on={{
                  editRoom: () => openTenant(tenant),
                  invite: () => inviteFriends(tenant),
                  remindUnpaid: () => remindUnpaid(tenant),
                  uploadMenu: (event) => uploadMenu(event, tenant),
                  closeOrder: () => {
                    setActiveTenant(tenant);
                    setModal("archive");
                  },
                  previewMenu: () =>
                    setMenuPreview({
                      url: tenant.menuImageUrl,
                      name: tenant.name,
                    }),
                  togglePaid: (order) => togglePaid(tenant, order),
                  addOrder: () => openOrder(tenant),
                  editOrder: (order) => openOrder(tenant, order),
                  deleteOrder: (order) => {
                    setActiveTenant(tenant);
                    setActiveOrder(order);
                    setModal("delete");
                  },
                  deleteRoom: () => {
                    setActiveTenant(tenant);
                    setModal("deleteTenant");
                  },
                }}
              />
            ),
          )}
          {!showSkeleton && activeTab === "order" && visibleTenants.length > 0 && (
            <button
              className="add-tenant-button"
              onClick={() => openTenant()}
              disabled={loginState !== "ready"}
            >
              Create order room
            </button>
          )}
        </div>
      </main>
      {friendPromptOpen && (
        <FriendPrompt
          ref={dialogRef}
          onAdd={addOfficialAccount}
          onClose={dismissFriendPrompt}
        />
      )}
      {modal === "tenant" && (
        <TenantModal
          ref={dialogRef}
          tenant={editingTenant}
          onCancel={() => setModal(null)}
          onSave={saveTenant}
          onError={setError}
        />
      )}
      {modal === "order" && (
        <OrderModal
          ref={dialogRef}
          tenant={activeTenant}
          order={activeOrder}
          stock={activeStock}
          profileName={profileName}
          form={form}
          onChange={updateField}
          error={orderError}
          isWorking={isWorking}
          blocked={newOrderBlocked}
          onCancel={() => setModal(null)}
          onSubmit={saveOrder}
          onViewMenu={() =>
            setMenuPreview({
              url: activeTenant.menuImageUrl,
              name: activeTenant.name,
            })
          }
        />
      )}
      {modal === "delete" && (
        <ConfirmDialog
          ref={dialogRef}
          id="delete-order-title"
          title="Delete this order?"
          confirmLabel="Delete"
          onCancel={() => setModal(null)}
          onConfirm={deleteOrder}
        >
          <p>
            This order will be removed from the list and cannot be restored.
          </p>
        </ConfirmDialog>
      )}
      {modal === "deleteTenant" && (
        <ConfirmDialog
          ref={dialogRef}
          id="delete-room-title"
          title={`Delete ${activeTenant?.name}?`}
          confirmLabel="Delete order room"
          onCancel={() => setModal(null)}
          onConfirm={deleteTenant}
        >
          <p>
            The room, its active orders, and its history will be permanently
            deleted.
          </p>
        </ConfirmDialog>
      )}
      {modal === "archive" && (
        <ConfirmDialog
          ref={dialogRef}
          id="archive-dialog-title"
          title={`Close ${activeTenant?.name}?`}
          confirmLabel="Close order"
          confirmVariant="primary"
          onCancel={() => setModal(null)}
          onConfirm={archiveOrders}
        >
          <div className="archive-confirm-summary">
            <span>{itemCount(activeTenant?.orders)} items</span>
            <strong>
              {formatCurrency(
                groupTotal(activeTenant?.orders),
                activeTenant?.currency_code,
              )}
            </strong>
          </div>
          <p>
            The orders will be saved to History. Participants will no longer be
            able to add or edit orders.
          </p>
        </ConfirmDialog>
      )}
      {menuPreview && (
        <MenuPreview
          ref={dialogRef}
          url={menuPreview.url}
          name={menuPreview.name}
          onClose={() => setMenuPreview(null)}
        />
      )}
    </>
  );
}
