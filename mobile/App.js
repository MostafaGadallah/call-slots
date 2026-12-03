import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, FlatList, Linking, Alert, ActivityIndicator, StyleSheet,
  ScrollView, Platform, StatusBar, Image, BackHandler, KeyboardAvoidingView, AppState,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';

// The server the app talks to. For a build pointed at your hosted backend set EXPO_PUBLIC_API_URL (see eas.json). It can still be changed on the sign-in screen.
const DEFAULT_SERVER = (process.env.EXPO_PUBLIC_API_URL || 'http://192.168.1.10:4000').trim().replace(/\/+$/, '');
const C = { bg: '#F8E2D4', red: '#6F0708', row: '#E8CFC6', line: '#6F0708', soft: '#B98A87' };
// same wording as the team's sheet
const FB = [
  ['will_come', 'Confirmed'], ['wont_come', 'Declined'], ['no_answer', 'Not answered'],
  ['thinking', 'Not sure'], ['waiting', 'Waiting for reply'], ['wrong_number', 'Wrong number'],
];
const OLD_FB = { answered: 'Answered', attended: 'Attended' };
const MODES = [['call', 'Calls only'], ['whatsapp', 'WhatsApp only'], ['both', 'Both']];
const modeLabel = k => (MODES.find(m => m[0] === k) || [])[1];
const fbLabel = k => (FB.find(f => f[0] === k) || [])[1] || OLD_FB[k];

let SERVER = '';
let TOKEN = '';
async function api(path, method = 'GET', body) {
  const r = await fetch(SERVER + '/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Request failed'); e.status = r.status; throw e; }
  return j;
}

// ---------- fingerprint ----------
const CREDS = 'login_creds';
async function bioAvailable() {
  try { return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync()); } catch { return false; }
}
async function bioPrompt() {
  try { return (await LocalAuthentication.authenticateAsync({ promptMessage: 'Sign in with fingerprint', cancelLabel: 'Cancel' })).success; } catch { return false; }
}
const loadCreds = async () => { try { const v = await SecureStore.getItemAsync(CREDS); return v ? JSON.parse(v) : null; } catch { return null; } };
const saveCreds = v => SecureStore.setItemAsync(CREDS, JSON.stringify(v));
const clearCreds = () => SecureStore.deleteItemAsync(CREDS).catch(() => {});

async function doLogin(server, username, password) {
  SERVER = server.trim().replace(/\/+$/, ''); TOKEN = '';
  const r = await api('/login', 'POST', { username: username.trim(), password });
  TOKEN = r.token;
  await AsyncStorage.multiSet([['server', SERVER], ['token', r.token]]);
  return r.user;
}
const netMsg = e => (e.message === 'Network request failed' ? 'Cannot reach the server. Check your internet and the server address. (If the free server was asleep, wait 20 seconds and try again.)' : e.message);

// ---------- shared look ----------
function Screen({ children, onBack, right }) {
  return (
    <View style={s.screen}>
      <Image source={require('./assets/bg.png')} style={s.bgArt} resizeMode="cover" pointerEvents="none" />
      <View style={s.top}>
        {onBack ? <TouchableOpacity onPress={onBack} style={s.backBtn}><Text style={s.backT}>‹</Text></TouchableOpacity> : null}
        <Image source={require('./assets/logo.png')} style={s.logo} resizeMode="contain" />
        <View style={{ flex: 1 }} />
        {right}
      </View>
      <View style={s.content}>{children}</View>
    </View>
  );
}
const Title = ({ children, sub }) => (
  <View style={{ alignItems: 'center', marginTop: 8, marginBottom: 14 }}>
    <Text style={s.title} numberOfLines={2} adjustsFontSizeToFit>{children}</Text>
    {sub ? <Text style={s.sub} numberOfLines={3}>{sub}</Text> : null}
  </View>
);
const Btn = ({ label, onPress, disabled, outline, style, busy }) => (
  <TouchableOpacity activeOpacity={0.8} onPress={onPress} disabled={disabled || busy}
    style={[s.btn, outline && s.btnOutline, disabled && { opacity: 0.45 }, style]}>
    {busy ? <ActivityIndicator color={outline ? C.red : '#fff'} /> : <Text style={[s.btnT, outline && { color: C.red }]}>{label}</Text>}
  </TouchableOpacity>
);

// ---------- login ----------
function Login({ onDone, hasCreds, onForget }) {
  const [server, setServer] = useState(DEFAULT_SERVER);
  const [showServer, setShowServer] = useState(!process.env.EXPO_PUBLIC_API_URL);
  const [u, setU] = useState(''); const [p, setP] = useState('');
  const [busy, setBusy] = useState(false);
  const [bioOk, setBioOk] = useState(false);
  const tried = useRef(false);

  useEffect(() => { AsyncStorage.getItem('server').then(v => { if (v) { setServer(v); setShowServer(false); } }); }, []);

  const finish = async (user, creds) => {
    if (creds && await bioAvailable() && !(await loadCreds())) {
      Alert.alert('Sign in faster?', 'Use your fingerprint next time instead of typing the password.', [
        { text: 'Not now', style: 'cancel', onPress: () => onDone(user) },
        { text: 'Use fingerprint', onPress: async () => { await saveCreds(creds); onDone(user); } },
      ]);
    } else onDone(user);
  };
  const go = async () => {
    setBusy(true);
    try { const user = await doLogin(server, u, p); await finish(user, { server: server.trim(), username: u.trim(), password: p }); }
    catch (e) { Alert.alert('Sign in failed', netMsg(e)); }
    setBusy(false);
  };
  const bio = useCallback(async () => {
    const creds = await loadCreds(); if (!creds) return;
    if (!(await bioPrompt())) return;
    setBusy(true);
    try { onDone(await doLogin(creds.server, creds.username, creds.password)); }
    catch (e) { Alert.alert('Sign in failed', netMsg(e) + (e.status === 401 ? '\nYour password changed. Sign in with it once more.' : '')); if (e.status === 401) { await clearCreds(); onForget(); } }
    setBusy(false);
  }, []);
  useEffect(() => { bioAvailable().then(setBioOk); }, []);
  useEffect(() => { if (hasCreds && !tried.current) { tried.current = true; bio(); } }, [hasCreds]);

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 24, paddingTop: 0 }} keyboardShouldPersistTaps="handled">
        <Title sub="Sign in to continue">WELCOME</Title>
        {hasCreds && bioOk ? <Btn label="Sign in with fingerprint" onPress={bio} busy={busy} style={{ marginBottom: 18 }} /> : null}
        <Text style={s.label}>Username</Text>
        <TextInput style={s.input} value={u} onChangeText={setU} autoCapitalize="none" autoCorrect={false} />
        <Text style={s.label}>Password</Text>
        <TextInput style={s.input} value={p} onChangeText={setP} secureTextEntry />
        {showServer ? <>
          <Text style={s.label}>Server address</Text>
          <TextInput style={s.input} value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
        </> : <TouchableOpacity onPress={() => setShowServer(true)}><Text style={s.link}>Change server address</Text></TouchableOpacity>}
        <Btn label="Sign in" onPress={go} busy={busy} style={{ marginTop: 22 }} />
        {hasCreds ? <TouchableOpacity onPress={async () => { await clearCreds(); onForget(); }}><Text style={s.link}>Turn off fingerprint sign-in</Text></TouchableOpacity> : null}
      </ScrollView>
    </Screen>
  );
}

// ---------- days ----------
// ---------- events (only shown when more than one event is active) ----------
function Events({ user, events, onPick, onLogout, onRefresh }) {
  return (
    <Screen right={<TouchableOpacity onPress={onLogout}><Text style={s.logout}>Logout</Text></TouchableOpacity>}>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        <View style={{ alignItems: 'center', marginTop: 50 }}>
          <Text style={s.hero} numberOfLines={1} adjustsFontSizeToFit>180 DARAGA CALLS</Text>
          <Text style={s.heroSub}>SELECT THE EVENT</Text>
          <Text style={s.hi}>Hi, {user.name}</Text>
        </View>
        <View style={{ marginTop: 30, paddingHorizontal: 24, gap: 14 }}>
          {events.map(e => (
            <TouchableOpacity key={e.id} activeOpacity={0.8} style={s.eventBtn} onPress={() => onPick(e.id)}>
              <Text style={s.eventT}>{e.name}</Text>
              {e.mine_pending ? <View style={s.badge}><Text style={s.badgeT}>{e.mine_pending}</Text></View> : null}
            </TouchableOpacity>
          ))}
        </View>
        <TouchableOpacity onPress={onRefresh}><Text style={[s.link, { marginTop: 24 }]}>Refresh</Text></TouchableOpacity>
      </ScrollView>
    </Screen>
  );
}

function Days({ user, eventName, days, onBack, onPick, onLogout, onRefresh }) {
  return (
    <Screen onBack={onBack} right={<TouchableOpacity onPress={onLogout}><Text style={s.logout}>Logout</Text></TouchableOpacity>}>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }} refreshing={false}>
        <View style={{ alignItems: 'center', marginTop: 50 }}>
          <Text style={s.hero} numberOfLines={1} adjustsFontSizeToFit>180 DARAGA CALLS</Text>
          <Text style={s.heroSub}>{eventName ? eventName.toUpperCase() + '  ·  ' : ''}SELECT THE DAY</Text>
          <Text style={s.hi}>Hi, {user.name}</Text>
        </View>
        <View style={s.dayGrid}>
          {days.map(d => (
            <TouchableOpacity key={d.day} activeOpacity={0.8} style={[s.dayBtn, !d.total && { opacity: 0.4 }]} onPress={() => onPick(d.day)}>
              <Text style={s.dayT}>Day {d.day}</Text>
              {d.mine_pending ? <View style={s.badge}><Text style={s.badgeT}>{d.mine_pending}</Text></View> : null}
              {d.total ? <Text style={s.daySub}>{d.available} left</Text> : <Text style={s.daySub}>empty</Text>}
            </TouchableOpacity>
          ))}
        </View>
        <TouchableOpacity onPress={onRefresh}><Text style={[s.link, { marginTop: 24 }]}>Refresh</Text></TouchableOpacity>
      </ScrollView>
    </Screen>
  );
}

// ---------- auto-sender: opens the next person's WhatsApp chat on a timer; YOU still tap Send every time ----------
const AUTO_INTERVALS = [10, 15, 20, 30, 45, 60];
const AUTO_DEFAULT_INTERVAL = 20;   // seconds
const AUTO_HARD_CAP = 50;           // never more than this many chats per day, however you set it
const AUTO_LEAD = 5;                // seconds to get split screen ready before the first chat opens
const todayKey = () => 'auto_opened_' + new Date().toISOString().slice(0, 10);

function AutoSender({ list, onBack, refresh }) {
  const [interval, setIv] = useState(AUTO_DEFAULT_INTERVAL);
  const [maxN, setMaxN] = useState(20);
  const [openedToday, setOpenedToday] = useState(0);
  const [phase, setPhase] = useState('setup');       // setup | running | paused | done
  const [idx, setIdx] = useState(0);                 // how many chats were opened in this run
  const [left, setLeft] = useState(0);               // seconds until the next chat opens
  const [why, setWhy] = useState('');
  const queue = useRef([]); const st = useRef({ idx: 0, left: 0, phase: 'setup', opened: 0 });
  const timer = useRef(null);
  useEffect(() => { AsyncStorage.getItem(todayKey()).then(v => setOpenedToday(parseInt(v || '0', 10) || 0)); return () => clearInterval(timer.current); }, []);
  const remainingToday = Math.max(0, AUTO_HARD_CAP - openedToday);
  const total = Math.min(maxN, remainingToday, list.length);

  const stop = reason => { clearInterval(timer.current); st.current.phase = 'done'; setPhase('done'); setWhy(reason); refresh && refresh(); };
  const openNext = async () => {
    const c = queue.current[st.current.idx];
    if (!c || st.current.idx >= queue.current.length) return stop('All people in this run were opened.');
    try {
      await Linking.openURL('https://wa.me/' + c.wa_phone + '?text=' + encodeURIComponent(c.message || ''));
    } catch { return stop('WhatsApp could not be opened. Stopped.'); }
    api('/contacts/' + c.id + '/log', 'POST', { channel: 'whatsapp' }).catch(() => {});
    st.current.idx += 1; st.current.opened += 1; setIdx(st.current.idx);
    const n = openedToday + st.current.opened; AsyncStorage.setItem(todayKey(), String(n)); setOpenedToday(n);
    if (st.current.idx >= queue.current.length) { st.current.left = interval; setLeft(interval); st.current.finalWait = true; }
    else { st.current.left = interval; setLeft(interval); }
  };
  const tick = () => {
    if (st.current.phase !== 'running') return;
    if (st.current.left > 1) { st.current.left -= 1; setLeft(st.current.left); return; }
    if (st.current.finalWait) return stop('All people in this run were opened.');
    openNext();
  };
  const start = () => {
    queue.current = list.slice(0, total); st.current = { idx: 0, left: AUTO_LEAD, phase: 'running', opened: 0 };
    setIdx(0); setLeft(AUTO_LEAD); setPhase('running'); setWhy('');
    clearInterval(timer.current); timer.current = setInterval(tick, 1000);
  };
  const confirmStart = () => Alert.alert('Before you start',
    `WhatsApp can ban numbers that send many messages fast. Going over about 50 people can get your number banned.\n\nThis run: ${total} people, one every ${interval} seconds. You must tap Send in WhatsApp for each one. Continue?`,
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Start', onPress: start }]);
  const pause = () => { st.current.phase = st.current.phase === 'running' ? 'paused' : 'running'; setPhase(st.current.phase); };
  const next = queue.current[idx];

  return (
    <Screen onBack={() => { clearInterval(timer.current); onBack(); }}>
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 0, paddingBottom: 40 }}>
        <Title sub="Opens each WhatsApp chat for you. You tap Send.">Auto-sender</Title>
        {phase === 'setup' ? <>
          <View style={[s.infoBox, { borderColor: '#B3261E', backgroundColor: '#FDECEA' }]}>
            <Text style={[s.infoT, { color: '#B3261E', fontWeight: '800' }]}>Warning: risk of a WhatsApp ban</Text>
            <Text style={s.infoT}>Sending messages to more than about {AUTO_HARD_CAP} people can get your WhatsApp number banned. This tool stops by itself at {AUTO_HARD_CAP} chats a day. It never sends anything: you must tap Send in WhatsApp every time.</Text>
          </View>
          <Text style={s.section}>How to use</Text>
          <Text style={s.hint}>1. Put your phone in split screen: this app on one side, WhatsApp on the other.{'\n'}2. Tap Start. After {AUTO_LEAD} seconds the first chat opens with the message filled in.{'\n'}3. Tap Send in WhatsApp. The next chat opens by itself after the time you choose.</Text>
          <Text style={s.section}>Seconds between chats</Text>
          <View style={s.quick}>{AUTO_INTERVALS.map(n => <TouchableOpacity key={n} onPress={() => setIv(n)} style={[s.quickBtn, interval === n && s.modeOn]}><Text style={[s.modeT, interval === n && { color: '#fff' }]}>{n}s</Text></TouchableOpacity>)}</View>
          <Text style={s.hint}>Default {AUTO_DEFAULT_INTERVAL}s. Longer is safer.</Text>
          <Text style={s.section}>How many people this run</Text>
          <View style={s.quick}>{[10, 20, 30, 50].map(n => <TouchableOpacity key={n} onPress={() => setMaxN(n)} style={[s.quickBtn, maxN === n && s.modeOn]}><Text style={[s.modeT, maxN === n && { color: '#fff' }]}>{n}</Text></TouchableOpacity>)}</View>
          <Text style={s.hint}>{list.length} people are waiting for a WhatsApp. Opened today: {openedToday} of {AUTO_HARD_CAP} allowed.</Text>
          <Btn label={remainingToday ? `Start: ${total} people, every ${interval}s` : 'Daily limit reached'} disabled={!total} onPress={confirmStart} style={{ marginTop: 16 }} />
        </> : null}
        {phase === 'running' || phase === 'paused' ? <>
          <View style={s.msgBox}>
            <Text style={s.msgLabel}>{phase === 'paused' ? 'Paused' : idx === 0 ? 'Starting. Get split screen ready.' : 'Tap Send in WhatsApp now'}</Text>
            <Text style={[s.msgT, { fontSize: 44, fontWeight: '800', textAlign: 'center' }]}>{left}s</Text>
            <Text style={s.msgT}>{idx} of {queue.current.length} opened{queue.current[idx] ? `. Next: ${queue.current[idx].name}` : '. Last one is open.'}</Text>
          </View>
          <View style={s.reqRow}>
            <Btn label={phase === 'paused' ? 'Resume' : 'Pause'} outline onPress={pause} style={{ flex: 1 }} />
            <Btn label="STOP" onPress={() => stop('Stopped by you.')} style={{ flex: 1, backgroundColor: '#B3261E' }} />
          </View>
          <Text style={s.hint}>Opened today: {openedToday} of {AUTO_HARD_CAP}. The app counts chats it opened, not messages you actually sent.</Text>
        </> : null}
        {phase === 'done' ? <>
          <View style={s.msgBox}><Text style={s.msgLabel}>Finished</Text><Text style={s.msgT}>{why} {st.current.opened} chats were opened. Open each person to set the result (Confirmed, Waiting for reply...).</Text></View>
          <Btn label="Back to my list" onPress={onBack} style={{ marginTop: 16 }} />
        </> : null}
      </ScrollView>
    </Screen>
  );
}

// ---------- one day: my list ----------
function DayView({ day, eventId, eventName, info, contacts, onBack, onOpen, onRequest, onGiveBack, refresh }) {
  const [count, setCount] = useState('10');
  const [mode, setMode] = useState('both');
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(false);
  const mine = contacts.filter(c => c.day === day && c.event_id === eventId);
  const waList = mine.filter(c => !c.feedback && c.mode !== 'call' && c.wa_phone);
  // free people, plus people another member could not finish on the other channel (calls-only / WhatsApp-only requests)
  const extra = !info ? 0 : mode === 'call' ? info.handoff_call : mode === 'whatsapp' ? info.handoff_whatsapp : 0;
  const availableNow = info ? info.available + extra : 0;
  const done = mine.filter(c => c.feedback).length;
  const pending = mine.length - done;
  const request = async () => {
    const n = parseInt(count, 10);
    if (!n || n < 1) return Alert.alert('Enter how many people you want');
    setBusy(true); await onRequest(n, mode); setBusy(false);
  };
  const giveBack = () => Alert.alert('Give back', `Give back the ${pending} people you have not finished? They go to someone else.`, [
    { text: 'Cancel', style: 'cancel' }, { text: 'Give back', style: 'destructive', onPress: onGiveBack },
  ]);
  if (auto) return <AutoSender list={waList} onBack={() => { setAuto(false); refresh(); }} refresh={refresh} />;
  return (
    <Screen onBack={onBack}>
      <Title sub={`${eventName ? eventName + '  ·  ' : ''}${done} of ${mine.length} done`}>{`Day ${day}`}</Title>
      <View style={s.modeRow}>
        {MODES.map(([k, label]) => (
          <TouchableOpacity key={k} activeOpacity={0.8} onPress={() => setMode(k)} style={[s.modeBtn, mode === k && s.modeOn]}>
            <Text style={[s.modeT, mode === k && { color: '#fff' }]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <View style={s.reqRow}>
        <TextInput style={[s.input, { width: 76, textAlign: 'center' }]} value={count} onChangeText={t => setCount(t.replace(/\D/g, ''))} keyboardType="number-pad" />
        <Btn label={`Get ${count || 0} people`} onPress={request} busy={busy} disabled={!availableNow} style={{ flex: 1, marginTop: 0 }} />
      </View>
      <View style={s.quick}>
        {['5', '10', '30', '50'].map(n => <TouchableOpacity key={n} onPress={() => setCount(n)} style={[s.quickBtn, count === n && s.modeOn]}><Text style={[s.modeT, count === n && { color: '#fff' }]}>{n}</Text></TouchableOpacity>)}
      </View>
      <Text style={s.hint}>{info ? `${availableNow} people available for you in this day${extra ? ` (${extra} were tried on the other channel by another member)` : ''}` : ''}</Text>
      {waList.length ? <TouchableOpacity onPress={() => setAuto(true)} style={{ marginBottom: 8 }}><Text style={s.link}>Auto-sender: open {waList.length} WhatsApp chats one by one (optional)</Text></TouchableOpacity> : null}
      <View style={s.table}>
        <View style={s.thead}><Text style={[s.th, { flex: 1 }]}>Name</Text><Text style={s.th}>Status</Text></View>
        <FlatList data={mine} keyExtractor={c => String(c.id)} refreshing={false} onRefresh={refresh}
          ListEmptyComponent={<Text style={s.empty}>No people yet. Choose how you want to work and tap "Get people".</Text>}
          renderItem={({ item, index }) => (
            <TouchableOpacity activeOpacity={0.7} onPress={() => onOpen(item.id)} style={[s.tr, index % 2 === 1 && { backgroundColor: C.row }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={s.td} numberOfLines={2}>{item.name}</Text>
                <Text style={s.tdPhone} numberOfLines={1}>{item.phone}  ·  {modeLabel(item.mode) || ''}</Text>
              </View>
              <View style={s.pill}><Text style={s.pillT} numberOfLines={2}>{fbLabel(item.feedback) || 'Pending'}</Text></View>
              <View style={[s.check, !item.feedback && s.checkOff]}>{item.feedback ? <Text style={s.checkT}>✓</Text> : null}</View>
            </TouchableOpacity>
          )} />
      </View>
      {pending > 0 ? <TouchableOpacity onPress={giveBack} style={{ marginBottom: 14 }}><Text style={s.link}>I can't continue, give back {pending} pending</Text></TouchableOpacity> : <View style={{ height: 6 }} />}
    </Screen>
  );
}

// ---------- one person ----------
function Person({ c, list, onBack, onChange, onOpen, onGiveBack }) {
  const [comment, setComment] = useState(c.comment || '');
  const [asked, setAsked] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setComment(c.comment || ''); setAsked(false); }, [c.id]);
  // when you come back from the phone/WhatsApp, feedback is right here
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st === 'active' && asked) setAsked('back'); });
    return () => sub.remove();
  }, [asked]);

  const save = async patch => {
    setSaving(true);
    try { onChange(await api('/contacts/' + c.id, 'PATCH', patch)); }
    catch (e) { Alert.alert('Could not save', netMsg(e)); }
    setSaving(false);
  };
  const call = () => { setAsked(true); api('/contacts/' + c.id + '/log', 'POST', { channel: 'call' }).catch(() => {}); Linking.openURL('tel:' + c.phone.replace(/\s/g, '')); };
  const wa = () => {
    setAsked(true);
    api('/contacts/' + c.id + '/log', 'POST', { channel: 'whatsapp' }).catch(() => {});
    Linking.openURL('https://wa.me/' + c.wa_phone + '?text=' + encodeURIComponent(c.message || '')).catch(() => Alert.alert('WhatsApp', 'Could not open WhatsApp'));
  };
  const idx = list.findIndex(x => x.id === c.id);
  const next = list.slice(idx + 1).find(x => !x.feedback) || list.find(x => !x.feedback && x.id !== c.id);
  const extras = Object.entries(c.extra || {});

  return (
    <Screen onBack={onBack}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 0, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          <Title sub={c.phone}>{c.name}</Title>
          {extras.length ? <View style={s.infoBox}>{extras.map(([k, v]) => <Text key={k} style={s.infoT}><Text style={{ fontWeight: '700' }}>{k}: </Text>{v}</Text>)}</View> : null}
          <View style={s.reqRow}>
            {c.mode !== 'whatsapp' ? <Btn label="Call" onPress={call} style={{ flex: 1, marginTop: 0 }} /> : null}
            {c.mode !== 'call' ? <Btn label="WhatsApp" onPress={wa} outline={c.mode !== 'whatsapp'} style={{ flex: 1, marginTop: 0 }} /> : null}
          </View>
          {c.root_id ? <Text style={s.hint}>Another member already tried this person on the other channel.</Text> : null}
          {c.message && c.mode !== 'call' ? <View style={s.msgBox}><Text style={s.msgLabel}>Message that will be sent</Text><Text style={s.msgT}>{c.message}</Text></View> : null}

          <Text style={[s.section, asked === 'back' && !c.feedback && { color: '#B3261E' }]}>{asked === 'back' && !c.feedback ? 'How did it go?' : 'Feedback'}</Text>
          <View style={s.fbGrid}>
            {FB.map(([k, label]) => {
              const on = c.feedback === k;
              return (
                <TouchableOpacity key={k} activeOpacity={0.8} style={[s.fb, on && s.fbOn]} onPress={() => save({ feedback: on ? null : k })}>
                  <Text style={[s.fbT, on && { color: '#fff' }]}>{label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <Text style={s.section}>Comment</Text>
          <TextInput style={[s.input, { height: 110, textAlignVertical: 'top' }]} multiline value={comment} onChangeText={setComment} placeholder="Write a note (optional)" placeholderTextColor={C.soft} />
          <Btn label={comment === (c.comment || '') ? 'Saved' : 'Save comment'} disabled={comment === (c.comment || '')} busy={saving} onPress={() => save({ comment })} style={{ marginTop: 12 }} />
          {!c.feedback ? <TouchableOpacity onPress={() => Alert.alert('Give back', 'Give this person back so someone else can take them?', [{ text: 'Cancel', style: 'cancel' }, { text: 'Give back', style: 'destructive', onPress: onGiveBack }])}><Text style={s.link}>I can't do this one, give it back</Text></TouchableOpacity> : null}
          {next ? <Btn label="Next person" outline onPress={() => onOpen(next.id)} style={{ marginTop: 12 }} /> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

// ---------- home (navigation) ----------
function Home({ user, onLogout }) {
  const [nav, setNav] = useState({ screen: 'loading' });
  const [events, setEvents] = useState([]);
  const [days, setDays] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [loading, setLoading] = useState(true);
  const eventsRef = useRef([]);

  // events first; with only one active event the app skips the event screen
  const load = useCallback(async (eventId) => {
    try {
      const ev = await api('/events'); setEvents(ev); eventsRef.current = ev;
      let e = eventId;
      if (!e && ev.length === 1) e = ev[0].id;
      if (e) { const [d, cs] = await Promise.all([api('/days?event_id=' + e), api('/contacts/mine')]); setDays(d); setContacts(cs); }
      setNav(n => (n.screen === 'loading' ? (e ? { screen: 'days', event: e } : { screen: 'events' }) : n));
    } catch (e) { if (e.status === 401) return onLogout(); Alert.alert('Error', netMsg(e)); }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const single = () => eventsRef.current.length === 1;
  const back = useCallback(() => {
    if (nav.screen === 'contact') { setNav({ screen: 'day', event: nav.event, day: nav.day }); load(nav.event); return true; }
    if (nav.screen === 'day') { setNav({ screen: 'days', event: nav.event }); load(nav.event); return true; }
    if (nav.screen === 'days' && !single()) { setNav({ screen: 'events' }); load(); return true; }
    return false;
  }, [nav]);
  useEffect(() => { const h = BackHandler.addEventListener('hardwareBackPress', back); return () => h.remove(); }, [back]);

  const request = async (event, day, n, mode) => {
    try {
      const r = await api('/slots', 'POST', { count: n, day, mode, event_id: event });
      if (r.granted < r.requested) Alert.alert('Done', `Only ${r.granted} people were left in this day.`);
      await load(event);
    } catch (e) { Alert.alert('No people added', netMsg(e)); }
  };
  const giveBack = async (path, event, then) => {
    try { await api(path, 'POST'); await load(event); then && then(); } catch (e) { Alert.alert('Could not give back', netMsg(e)); }
  };
  const update = u => setContacts(cs => cs.map(x => x.id === u.id ? u : x));
  const evName = id => (events.find(e => e.id === id) || {}).name;

  if (loading || nav.screen === 'loading') return <Screen><ActivityIndicator style={{ marginTop: 80 }} color={C.red} /></Screen>;
  if (nav.screen === 'events') return <Events user={user} events={events} onPick={id => { setNav({ screen: 'days', event: id }); load(id); }} onLogout={onLogout} onRefresh={() => load()} />;
  if (nav.screen === 'contact') {
    const c = contacts.find(x => x.id === nav.id);
    if (c) return <Person c={c} list={contacts.filter(x => x.day === nav.day && x.event_id === nav.event)} onBack={back} onChange={update} onOpen={id => setNav({ screen: 'contact', event: nav.event, day: nav.day, id })}
      onGiveBack={() => giveBack('/contacts/' + c.id + '/giveback', nav.event, () => setNav({ screen: 'day', event: nav.event, day: nav.day }))} />;
  }
  if (nav.screen === 'day' || nav.screen === 'contact')
    return <DayView day={nav.day} eventId={nav.event} eventName={events.length > 1 ? evName(nav.event) : ''} info={days.find(d => d.day === nav.day)} contacts={contacts} onBack={back}
      onOpen={id => setNav({ screen: 'contact', event: nav.event, day: nav.day, id })} onRequest={(n, m) => request(nav.event, nav.day, n, m)}
      onGiveBack={() => giveBack('/days/' + nav.day + '/giveback?event_id=' + nav.event, nav.event)} refresh={() => load(nav.event)} />;
  return <Days user={user} eventName={events.length > 1 ? evName(nav.event) : ''} days={days} onBack={single() ? null : back} onPick={d => setNav({ screen: 'day', event: nav.event, day: d })} onLogout={onLogout} onRefresh={() => load(nav.event)} />;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [hasCreds, setHasCreds] = useState(false);
  useEffect(() => {
    (async () => {
      try {
        const creds = await loadCreds();
        if (creds) setHasCreds(true);               // fingerprint sign-in is on: show login, it prompts right away
        else {
          const [[, server], [, token]] = await AsyncStorage.multiGet(['server', 'token']);
          if (server && token) { SERVER = server; TOKEN = token; setUser(await api('/me')); }
        }
      } catch {}
      setReady(true);
    })();
  }, []);
  const logout = async () => { TOKEN = ''; await AsyncStorage.removeItem('token'); setHasCreds(!!(await loadCreds())); setUser(null); };
  if (!ready) return <View style={s.screen}><ActivityIndicator style={{ marginTop: 120 }} color={C.red} /></View>;
  return (<>
    <StatusBar barStyle="dark-content" backgroundColor={C.bg} />
    {user ? <Home user={user} onLogout={logout} /> : <Login onDone={setUser} hasCreds={hasCreds} onForget={() => setHasCreds(false)} />}
  </>);
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 40 },
  bgArt: { position: 'absolute', left: 0, right: 0, bottom: 0, top: 0, width: '100%', height: '100%', opacity: 0.55 },
  content: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center' },
  top: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingTop: 6, paddingBottom: 6 },
  logo: { width: 56, height: 54 },
  backBtn: { paddingRight: 10, paddingVertical: 2 }, backT: { fontSize: 38, color: C.red, lineHeight: 40, fontWeight: '700' },
  logout: { color: C.red, fontWeight: '700', fontSize: 15, padding: 8 },
  title: { fontSize: 30, fontWeight: '800', color: C.red, textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.25)', textShadowOffset: { width: 1, height: 2 }, textShadowRadius: 3 },
  sub: { fontSize: 16, paddingHorizontal: 16, color: C.red, marginTop: 6, textAlign: 'center' },
  hero: { fontSize: 26, fontWeight: '800', letterSpacing: 2, textAlign: 'center', color: C.red, textShadowColor: 'rgba(0,0,0,0.25)', textShadowOffset: { width: 1, height: 2 }, textShadowRadius: 3 },
  heroSub: { fontSize: 15, letterSpacing: 1.5, color: C.red, marginTop: 22, textAlign: 'center', paddingHorizontal: 16 },
  hi: { color: C.red, marginTop: 10, opacity: 0.75 },
  dayGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 12, marginTop: 30, paddingHorizontal: 12 },
  eventBtn: { backgroundColor: C.red, borderRadius: 22, paddingVertical: 24, paddingHorizontal: 20, alignItems: 'center', elevation: 4 },
  eventT: { color: '#fff', fontSize: 20, fontWeight: '700' },
  dayBtn: { width: 104, height: 84, borderRadius: 22, backgroundColor: C.red, alignItems: 'center', justifyContent: 'center', elevation: 4 },
  dayT: { color: '#fff', fontSize: 19, fontWeight: '500' }, daySub: { color: '#F8E2D4', fontSize: 12, marginTop: 4 },
  badge: { position: 'absolute', top: -8, right: -6, minWidth: 26, height: 26, borderRadius: 13, backgroundColor: '#fff', borderWidth: 2, borderColor: C.red, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  badgeT: { color: C.red, fontWeight: '800', fontSize: 12 },
  label: { marginTop: 14, marginBottom: 6, color: C.red, fontWeight: '700', fontSize: 15 },
  input: { backgroundColor: '#fff', borderWidth: 2, borderColor: C.line, borderRadius: 14, padding: 12, fontSize: 16, color: '#2a0405' },
  btn: { backgroundColor: C.red, borderRadius: 16, paddingVertical: 15, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', marginTop: 20 },
  btnOutline: { backgroundColor: '#fff', borderWidth: 2, borderColor: C.red },
  btnT: { color: '#fff', fontWeight: '700', fontSize: 17 },
  link: { color: C.red, textDecorationLine: 'underline', textAlign: 'center', marginTop: 16, fontSize: 14 },
  reqRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center', paddingHorizontal: 16 },
  hint: { color: C.red, opacity: 0.75, textAlign: 'center', marginTop: 8, marginBottom: 10, fontSize: 13 },
  table: { flex: 1, marginHorizontal: 14, marginBottom: 90 > 0 ? 24 : 0, borderWidth: 2, borderColor: C.line, borderRadius: 20, overflow: 'hidden', backgroundColor: 'rgba(248,226,212,0.92)' },
  thead: { flexDirection: 'row', paddingHorizontal: 12, paddingVertical: 12, borderBottomWidth: 2, borderBottomColor: C.line },
  th: { color: C.red, fontWeight: '800', fontSize: 17 },
  tr: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 12, gap: 8 },
  td: { color: C.red, fontSize: 16 }, tdPhone: { color: C.red, opacity: 0.6, fontSize: 12, marginTop: 2 },
  pill: { maxWidth: '42%', flexShrink: 1, borderWidth: 1.5, borderColor: C.red, borderRadius: 10, backgroundColor: '#fff', paddingHorizontal: 10, paddingVertical: 7 },
  pillT: { color: C.red, fontWeight: '700', fontSize: 12, textAlign: 'center' },
  check: { width: 34, height: 34, borderRadius: 7, backgroundColor: C.red, alignItems: 'center', justifyContent: 'center' },
  checkOff: { backgroundColor: 'transparent', borderWidth: 2, borderColor: C.red },
  checkT: { color: '#fff', fontSize: 22, fontWeight: '800' },
  empty: { textAlign: 'center', color: C.red, padding: 30, opacity: 0.7 },
  infoBox: { backgroundColor: 'rgba(255,255,255,0.7)', borderRadius: 14, padding: 12, marginBottom: 14, borderWidth: 1.5, borderColor: C.line },
  infoT: { color: C.red, fontSize: 15, marginVertical: 1 },
  msgBox: { marginTop: 14, backgroundColor: 'rgba(255,255,255,0.7)', borderRadius: 14, padding: 12, borderWidth: 1.5, borderColor: C.line },
  msgLabel: { color: C.red, fontWeight: '700', fontSize: 12, marginBottom: 4, opacity: 0.8 }, msgT: { color: '#2a0405', fontSize: 15 },
  section: { color: C.red, fontWeight: '800', fontSize: 20, marginTop: 22, marginBottom: 10 },
  modeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, marginBottom: 12 },
  modeBtn: { flexGrow: 1, flexBasis: 100, justifyContent: 'center', paddingVertical: 11, borderRadius: 14, borderWidth: 2, borderColor: C.red, backgroundColor: '#fff', alignItems: 'center' },
  modeOn: { backgroundColor: C.red }, modeT: { color: C.red, fontWeight: '700', fontSize: 14 },
  quick: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, marginTop: 10 },
  quickBtn: { flexGrow: 1, minWidth: 52, paddingVertical: 7, borderRadius: 12, borderWidth: 1.5, borderColor: C.red, backgroundColor: '#fff', alignItems: 'center' },
  fbGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  fb: { flexGrow: 1, flexBasis: '45%', paddingVertical: 16, borderRadius: 16, backgroundColor: '#fff', borderWidth: 2, borderColor: C.red, alignItems: 'center' },
  fbOn: { backgroundColor: C.red }, fbT: { color: C.red, fontWeight: '700', fontSize: 16 },
});
