import { registerWithOnesa } from "../registration.mjs";
import React, { useMemo, useEffect, useRef, useState } from "react";
import { Alert, AppState, Linking, Platform, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { Body, Button, Panel, styles } from "./field-ui.jsx";
import BrandLockup from "./BrandLockup.jsx";
import Opening, { OpeningButton, OpeningLink } from "./Opening.jsx";
import { openDemo } from "./demo.mjs";
import {
  SESSION_KEY, accountNotice, createAccountRefresh, requestAccount, saveSession, signIn, verifyAccount,
} from "./mobile-account.mjs";

const reconnectNotice =
  "Reconnect to verify your Onesa account, or sign out to use the device planner.";

const openingTheme = {
  ink: "#0A1D27", accent: "#6CE4C4", onAccent: "#04231C", text: "#F4FAF9", soft: "#D5E3E3",
};
const lockupColors = { text: "#F4FAF9", brandSoft: "#A8E6D6" };

export default function AccountHome({ colors, children }) {
  const [account, setAccount] = useState(null);
  const [initialized, setInitialized] = useState(false);
  // The app opens on the welcome screen until a signed-in account is confirmed.
  const [opened, setOpened] = useState(true);
  const signedIn = useRef(false);
  const [locked, setLocked] = useState(true);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState("");
  const revision = useRef(0);
  const workingRef = useRef(false);
  const refresh = useMemo(() => createAccountRefresh(revision, async (attempt) => {
    try {
      const session = await SecureStore.getItemAsync(SESSION_KEY);
      const profile = session
        ? await verifyAccount(session, {
            current: () => attempt === revision.current,
          })
        : null;
      if (attempt !== revision.current) return;
      if (profile && !/^[a-f0-9]{64}$/.test(profile.storage_scope))
        throw Error("Invalid account response.");
      setAccount(profile);
      // A newly confirmed account goes straight to its planner; later checks never move the user.
      if (profile && !signedIn.current) setOpened(false);
      signedIn.current = !!profile;
      setNotice((previous) => previous === reconnectNotice ? "" : previous);
      setInitialized(true);
      setLocked(false);
    } catch (error) {
      if (attempt !== revision.current) return;
      setLocked(true);
      setOpened(true);
      setNotice(reconnectNotice);
      if (error.status === 401 || error.status === 403) {
        await SecureStore.deleteItemAsync(SESSION_KEY);
        if (attempt !== revision.current) return;
        signedIn.current = false;
        setLocked(false);
        setAccount(null);
        setInitialized(true);
        setNotice(error.message);
      }
    }
  }), []);
  useEffect(() => {
    refresh();
    const sub = AppState.addEventListener("change", (state) => {
      if (workingRef.current) return;
      if (state === "active") refresh();
      else {
        revision.current++;
        setLocked(true);
      }
    });
    const timer = setInterval(() => {
      if (!workingRef.current && AppState.currentState === "active")
        refresh({ periodic: true });
    }, 30000);
    return () => {
      revision.current++;
      sub.remove();
      clearInterval(timer);
    };
  }, [refresh]);

  async function act(action) {
    if (workingRef.current) return;
    workingRef.current = true;
    ++revision.current;
    setWorking(true);
    setNotice("");
    try {
      await action();
    } catch (error) {
      setNotice(accountNotice(error));
    } finally {
      setWorking(false);
      workingRef.current = false;
    }
  }
  async function login() {
    const session = await signIn(WebBrowser.openAuthSessionAsync);
    await saveSession(SecureStore, session);
    setLocked(true);
    await refresh();
  }
  async function logout() {
    setLocked(true);
    const session = await SecureStore.getItemAsync(SESSION_KEY);
    await SecureStore.deleteItemAsync(SESSION_KEY);
    signedIn.current = false;
    setAccount(null);
    setInitialized(true);
    setLocked(false);
    let confirmed = false;
    try {
      if (session)
        confirmed = (
          await requestAccount("/logout", { session, method: "POST" })
        ).central_signed_out;
    } catch {
      /* Local credentials have already been removed. */
    } finally {
      setNotice(
        confirmed
          ? "Signed out of Onesa."
          : "Signed out on this device. Sign-out from other apps is unconfirmed.",
      );
    }
  }
  const showAccount = opened || locked;
  return (
    <>
      {initialized && (
        <View
          style={{ flex: 1, display: showAccount ? "none" : "flex" }}
          accessibilityElementsHidden={showAccount}
          importantForAccessibility={
            showAccount ? "no-hide-descendants" : "auto"
          }
        >
          {children(account, () => setOpened(true))}
        </View>
      )}
      {showAccount && !account && (
        <Opening
          art={require("../assets/opening.jpg")}
          theme={openingTheme}
          lockup={<BrandLockup colors={lockupColors} size={30} />}
          title={"Where deliveries learn to fly."}
          lead="Plan a route, rehearse it, and keep every note in one place."
          note="Simulation only. No aircraft is connected or controlled."
          links={
            <>
              <OpeningLink theme={openingTheme} disabled={working || locked}
                onPress={() => act(() => registerWithOnesa(WebBrowser.openAuthSessionAsync, Platform.OS, "admin", login))}>
                Request administrator access
              </OpeningLink>
              <OpeningLink theme={openingTheme} disabled={working}
                onPress={() => act(() => Linking.openURL("https://portal.onesa.eu/account/security"))}>
                Recover account
              </OpeningLink>
              <OpeningLink theme={openingTheme} onPress={() => act(() => Linking.openURL("https://portal.onesa.eu/account/delete"))}>
                Delete account
              </OpeningLink>
              <OpeningLink theme={openingTheme} onPress={() => act(() => Linking.openURL("https://onesa.eu/en/privacy"))}>
                Privacy
              </OpeningLink>
            </>
          }
        >
          {!!notice && (
            <Text accessibilityLiveRegion="polite" style={[styles.openingNotice, { color: openingTheme.text }]}>
              {notice}
            </Text>
          )}
          {locked && !!notice ? (
            <>
              <OpeningButton theme={openingTheme} disabled={working} busy={working} onPress={() => act(refresh)}>
                {working ? "Checking…" : "Check connection"}
              </OpeningButton>
              <OpeningButton theme={openingTheme} kind="secondary" disabled={working} onPress={() => act(logout)}>
                Sign out of Onesa
              </OpeningButton>
            </>
          ) : (
            <>
              <OpeningButton theme={openingTheme} disabled={working || locked} busy={working} onPress={() => act(login)}>
                {working ? "Contacting Onesa…" : "Sign in with Onesa"}
              </OpeningButton>
              <OpeningButton theme={openingTheme} kind="secondary" disabled={working || locked}
                onPress={() => act(() => registerWithOnesa(WebBrowser.openAuthSessionAsync, Platform.OS, "user", login))}>
                Create an Onesa account
              </OpeningButton>
              <OpeningButton theme={openingTheme} kind="secondary" disabled={working || locked} onPress={() => { setNotice(""); setOpened(false); }}>
                Plan on this device
              </OpeningButton>
              <OpeningButton theme={openingTheme} kind="quiet" role="link"
                onPress={() => openDemo((url) => Linking.openURL(url), Alert.alert)}>
                Look around first
              </OpeningButton>
            </>
          )}
        </Opening>
      )}
      {showAccount && !!account && (
        <SafeAreaView style={[styles.root, { backgroundColor: colors.canvas }]}>
          <ScrollView contentContainerStyle={[styles.content, { paddingTop: 20 }]}>
            <BrandLockup colors={colors} />
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
              Your account
            </Text>
            <Panel colors={colors}>
              <View style={{ gap: 2 }}>
                <Text style={[styles.h3, { color: colors.text }]}>{account.name}</Text>
                <Body colors={colors} muted>{account.email}</Body>
                {account.global_admin && <Body colors={colors} muted>Onesa administrator</Body>}
              </View>
              {account.workspaces.map((w) => (
                <View key={w.id} style={[styles.row, styles.item, { borderColor: colors.border }]}>
                  <Body colors={colors} style={styles.grow}>{w.name} · {w.role}</Body>
                </View>
              ))}
              {!account.workspaces.length && (
                <Body colors={colors}>Ask an administrator for a Drone workspace.</Body>
              )}
              {!!notice && (
                <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.text }]}>{notice}</Text>
              )}
              {locked ? (
                <Button colors={colors} disabled={working} onPress={() => act(refresh)}>
                  {working ? "Checking…" : "Check connection"}
                </Button>
              ) : (
                <Button colors={colors} disabled={working} onPress={() => setOpened(false)}>
                  Open my field planner
                </Button>
              )}
              <Button colors={colors} secondary disabled={working} onPress={() => act(logout)}>
                Sign out of Onesa
              </Button>
            </Panel>
            <Button colors={colors} secondary onPress={() => act(() => Linking.openURL("https://portal.onesa.eu/account/delete"))}>
              Request account deletion
            </Button>
            <Button colors={colors} secondary onPress={() => act(() => Linking.openURL("https://onesa.eu/en/privacy"))}>
              Privacy notice
            </Button>
          </ScrollView>
        </SafeAreaView>
      )}
    </>
  );
}
