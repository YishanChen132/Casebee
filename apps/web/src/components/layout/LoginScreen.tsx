import {useEffect, useRef, useState, type ReactNode} from 'react';
import casebeeLogo from '../../assets/casebee.png';
import {startGoogleLogin} from '../../services/api';
import {Button} from '../ui/Button';

const googleHandoffKey = 'casebee:google-login-handoff';

export function readGoogleHandoff() {
  try {return window.sessionStorage.getItem(googleHandoffKey) === 'pending';}
  catch {return false;}
}

export function clearGoogleHandoff() {
  try {window.sessionStorage.removeItem(googleHandoffKey);}
  catch {return;}
}

export function AuthLayout({children}: {children: ReactNode}) {
  return <main className="auth-screen">
    <div className="auth-layout">
      <header className="auth-intro">
        <img src={casebeeLogo} alt="CaseBee" width="462" height="120" />
        <p className="auth-intro__headline"><span>把訊息</span><span>整理成案件。</span></p>
        <p className="auth-intro__description">
          <span>為自由工作者打造的私人工作區。</span>
          <span>集中整理 Gmail、LINE 訊息與客戶資料，<span className="auth-intro__phrase">掌握每個案件的進度。</span></span>
        </p>
      </header>
      <section className="auth-card" aria-labelledby="login-title">{children}</section>
    </div>
  </main>;
}

export function LoginScreen({loading, returningFromGoogle, notice, onRetry}: {
  loading: boolean; returningFromGoogle: boolean; notice?: string; onRetry?: () => void;
}) {
  const [starting, setStarting] = useState(false);
  const [loginError, setLoginError] = useState('');
  const startInProgress = useRef(false);
  const retried = useRef(false);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const error = loginError || notice;

  useEffect(() => {
    if (loading) return;
    if (error) alertRef.current?.focus();
    else if (retried.current) titleRef.current?.focus();
    retried.current = false;
  }, [error, loading]);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      clearGoogleHandoff();
      startInProgress.current = false;
      setStarting(false);
      setLoginError('已返回 CaseBee。你可以重新開啟 Google 登入。');
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  const signIn = async () => {
    if (startInProgress.current) return;
    startInProgress.current = true;
    setStarting(true);
    setLoginError('');
    try {
      const url = await startGoogleLogin();
      try {window.sessionStorage.setItem(googleHandoffKey, 'pending');}
      catch { /* The handoff still works when storage is unavailable. */ }
      window.location.assign(url);
    } catch {
      clearGoogleHandoff();
      startInProgress.current = false;
      setStarting(false);
      setLoginError('目前無法開啟 Google 登入。請確認網路連線後再試。');
    }
  };

  return <AuthLayout>
    <h1 id="login-title" tabIndex={-1} ref={titleRef}>登入 CaseBee</h1>
    <p className="auth-card__description">使用 Google 帳號進入你的工作區。</p>
    {error && !loading ? <p className="auth-card__error" role="alert" tabIndex={-1} ref={alertRef}>{error}</p> : null}
    {loading ? <p className="auth-card__status" role="status">{returningFromGoogle ? '正在確認 Google 登入結果…' : '正在確認登入狀態…'}</p> : onRetry ?
      <Button type="button" onClick={() => {retried.current = true; onRetry();}}>重新確認登入狀態</Button> :
      <Button className="auth-card__login" type="button" disabled={starting} aria-busy={starting} onClick={() => void signIn()}>
        {starting ? '正在開啟 Google 登入…' : '使用 Google 登入'}
      </Button>}
    {starting ? <p className="auth-card__pending" role="status">將開啟 Google 授權頁，完成後會回到 CaseBee。</p> : null}
    <small className="auth-card__note"><span>Google 登入用於驗證身分。</span><span>讀取 Gmail 須另行授權。</span></small>
  </AuthLayout>;
}
