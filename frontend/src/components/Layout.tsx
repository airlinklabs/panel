import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Child } from 'hono/jsx';
import { config } from '../config';
import type { PanelSettings, SessionUser } from '../lib/types';
import { defaultPanelSettings } from '../lib/types';
import { appearanceCssUrlsSync } from '../themes/theme-service';
import { ContextMenu } from './ContextMenu';
import { Modal } from './Modal';
import { Notifications } from './Notifications';

type LayoutProps = {
  title: string;
  user?: SessionUser | null;
  settings?: PanelSettings;
  path?: string;
  children?: Child;
};

/** Matches v1: localStorage wins, otherwise follow the OS preference. */
const THEME_BOOTSTRAP = `(function(){var s;try{s=localStorage.getItem('theme')}catch(e){}
var d=s==='dark'||(!s&&window.matchMedia('(prefers-color-scheme: dark)').matches);
document.documentElement.classList.toggle('dark',d);})();`;

/** Drop the floating file window state when the user leaves the server pages. */
const EDITOR_STATE_CLEANUP = `(function(){try{var p=window.location.pathname;if(p.indexOf('/server/')!==0)sessionStorage.removeItem('airlink:editorWindow');if(p.indexOf('/websites/')!==0)sessionStorage.removeItem('airlink:websiteEditorWindow');}catch(e){}})();`;

const THEME_TOGGLE = `(function(){
var root=document.documentElement;
function sheets(){return {light:document.getElementById('light-theme-css'),dark:document.getElementById('dark-theme-css')};}
function apply(){var s=sheets(),dark=root.classList.contains('dark');
if(s.light)s.light.disabled=dark;if(s.dark)s.dark.disabled=!dark;}
function dot(){return document.querySelector('#theme-toggle .dot');}
function position(){var el=dot();if(el)el.classList.toggle('translate-x-6',root.classList.contains('dark'));}
function toggle(){var dark=root.classList.toggle('dark');
try{localStorage.setItem('theme',dark?'dark':'light')}catch(e){}
apply();position();var active=document.querySelector('.nav-link.active');
if(active)active.style.color=dark?'#ffffff':'#0a0a0a';}
var button=document.getElementById('theme-toggle');
if(button)button.addEventListener('click',toggle);
apply();position();root.classList.remove('js-loading');})();`;

/** Bump automatically when v2.css changes so browsers cannot keep stale layout rules. */
const V2_CSS_VERSION = (() => {
  try {
    const file = fileURLToPath(new URL('../../public/v2.css', import.meta.url));
    return String(Math.floor(statSync(file).mtimeMs));
  } catch {
    return '1';
  }
})();

function assetUrl(value: string, fallback: string): string {
  const clean = (value || fallback).replace(/^(\.\.\/)+/, '').replace(/^\.\//, '').replace(/^\//, '');
  return `/${clean}`;
}

type IconName = 'servers' | 'dashboard' | 'settings' | 'palette' | 'users' | 'nodes' | 'images' | 'logout' | 'account' | 'plus' | 'docs' | 'key' | 'shield' | 'chart' | 'globe';

function Icon({ name }: { name: IconName }): Child {
  const common = {
    xmlns: 'http://www.w3.org/2000/svg',
    fill: 'none',
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    stroke: 'currentColor',
    class: 'w-5 h-5 mt-0.5 shrink-0',
  };
  switch (name) {
    case 'servers':
      return (
        <svg {...common} fill="currentColor">
          <path d="M12.378 1.602a.75.75 0 0 0-.756 0L3 6.632l9 5.25 9-5.25-8.622-5.03ZM21.75 7.93l-9 5.25v9l8.628-5.032a.75.75 0 0 0 .372-.648V7.93ZM11.25 22.18v-9l-9-5.25v8.57a.75.75 0 0 0 .372.648l8.628 5.033Z" />
        </svg>
      );
    case 'dashboard':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25h-2.25A2.25 2.25 0 0 1 13.5 18v-2.25Z" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
        </svg>
      );
    case 'palette':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4.098 19.902a3.75 3.75 0 0 0 5.304 0l6.401-6.402M6.75 21A3.75 3.75 0 0 1 3 17.25V4.125C3 3.504 3.504 3 4.125 3h5.25c.621 0 1.125.504 1.125 1.125v4.125M6.75 21a3.75 3.75 0 0 0 3-1.5l8.25-11.25M6.75 21h2.484c.61 0 1.175-.21 1.608-.56l1.203-.964A3.75 3.75 0 0 0 13.5 17.25V6.375C13.5 5.754 14.004 5.25 14.625 5.25h5.25c.621 0 1.125.504 1.125 1.125v6.75a3.75 3.75 0 0 1-3.75 3.75h-1.5" />
        </svg>
      );
    case 'users':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z" />
        </svg>
      );
    case 'nodes':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="m21 7.5-9-5.25L3 7.5m18 0-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9" />
        </svg>
      );
    case 'globe':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0 0c2.485 0 4.5-4.03 4.5-9s-2.015-9-4.5-9m0 18c-2.485 0-4.5-4.03-4.5-9s2.015-9 4.5-9M3.6 9h16.8M3.6 15h16.8" />
        </svg>
      );
    case 'images':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5v10.5H3.75V6.75Zm0 3h16.5M8.25 3.75h7.5a1.5 1.5 0 0 1 1.5 1.5v1.5H6.75v-1.5a1.5 1.5 0 0 1 1.5-1.5ZM8.25 13.5h.008v.008H8.25V13.5Zm3.75 0h.008v.008H12V13.5Zm3.75 0h.008v.008h-.008V13.5Z" />
        </svg>
      );
    case 'account':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z" />
        </svg>
      );
    case 'logout':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 9V5.25A2.25 2.25 0 0 1 10.5 3h6a2.25 2.25 0 0 1 2.25 2.25v13.5A2.25 2.25 0 0 1 16.5 21h-6a2.25 2.25 0 0 1-2.25-2.25V15m-3 0-3-3m0 0 3-3m-3 3H15" />
        </svg>
      );
    case 'docs':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5" />
        </svg>
      );
    case 'key':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1 1 21.75 8.25Z" />
        </svg>
      );
    case 'chart':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z" />
        </svg>
      );
    case 'shield':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75m-3-7.036A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285Z" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
        </svg>
      );
  }
}

type NavItem = { href: string; label: string; icon: IconName; active: boolean };

function SidebarLink({ item }: { item: NavItem }) {
  return (
    <li class="nav-item">
      <a
        href={item.href}
        class={`nav-link mt-1 text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white px-4 mx-4 group flex gap-x-3 py-2 rounded-xl text-sm leading-6 font-normal transition-all duration-200${item.active ? ' active' : ''}`}
        aria-current={item.active ? 'page' : undefined}
      >
        <span class="nav-icon-wrap"><Icon name={item.icon} /></span>
        <span>{item.label}</span>
      </a>
    </li>
  );
}

function isActive(path: string, href: string): boolean {
  return path === href || path.startsWith(`${href}/`);
}

function AuthenticatedShell({
  title,
  user,
  settings,
  path,
  children,
}: Required<Pick<LayoutProps, 'title' | 'settings' | 'path'>> & {
  user: SessionUser;
  children?: Child;
}) {
  const mainItems: NavItem[] = [
    { href: '/dashboard', label: 'Dashboard', icon: 'dashboard', active: path === '/dashboard' || path.startsWith('/server/') },
    { href: '/websites', label: 'Websites', icon: 'globe', active: isActive(path, '/websites') },
    { href: '/account', label: 'Account', icon: 'account', active: isActive(path, '/account') },
    { href: '/docs', label: 'API docs', icon: 'docs', active: isActive(path, '/docs') },
  ];
  const adminItems: NavItem[] = [
    { href: '/admin', label: 'Overview', icon: 'dashboard', active: path === '/admin' },
    { href: '/admin/analytics', label: 'Analytics', icon: 'chart', active: path.startsWith('/admin/analytics') },
    {
      href: '/admin/servers',
      label: 'Servers',
      icon: 'servers',
      active: isActive(path, '/admin/servers'),
    },
    { href: '/admin/users', label: 'Users', icon: 'users', active: isActive(path, '/admin/users') },
    { href: '/admin/nodes', label: 'Nodes', icon: 'nodes', active: isActive(path, '/admin/nodes') },
    { href: '/admin/qemu', label: 'Virtualization', icon: 'nodes', active: path.startsWith('/admin/qemu') },
    { href: '/admin/images', label: 'Images', icon: 'images', active: path.startsWith('/admin/images') },
    { href: '/admin/api-keys', label: 'API keys', icon: 'key', active: path.startsWith('/admin/api-keys') },
    {
      href: '/admin/settings',
      label: 'Settings',
      icon: 'settings',
      active: path.startsWith('/admin/settings') || path.startsWith('/admin/security'),
    },
  ];

  return (
    <>
      <div id="pc-sidebar" class="sidebar transition hidden lg:fixed lg:inset-y-0 lg:z-50 lg:flex lg:w-56 lg:flex-col left-0">
        <div id="pc-sidebar2" class="flex flex-col h-full bg-white/8 dark:bg-[#141414]/8 backdrop-blur-xl border-r border-neutral-200/30 dark:border-white/5">
          <div class="pl-6 pt-4 pb-4 flex min-w-0 shrink-0">
            <a href="/dashboard" class="flex items-center min-w-0">
              <img
                src={assetUrl(settings.logo, '/assets/logo.png')}
                alt="Logo"
                class="logo-bg bg-neutral-950/90 p-1 dark:bg-transparent h-10 w-10 rounded-xl mr-3 shrink-0 inline-flex"
              />
              <div class="min-w-0">
                <h1 class="text-neutral-700 dark:text-white font-medium tracking-tight text-lg truncate min-w-0">
                  {settings.title || config.appName}
                </h1>
                <p class="codename-badge">{settings.codename || config.codename}</p>
              </div>
            </a>
          </div>

          <nav class="flex-1 overflow-y-auto">
            <ul role="list" class="py-2">
              <ul role="list" class="-mx-2 space-y-1 relative">
                <p class="nav-section-label">Panel</p>
                {mainItems.map((item) => <SidebarLink item={item} key={item.href} />)}
                {user.isAdmin && (
                  <>
                    <p class="nav-section-label">Admin</p>
                    {adminItems.map((item) => <SidebarLink item={item} key={item.href} />)}
                  </>
                )}
              </ul>
            </ul>
          </nav>

          <div class="sidebar-footer">
            <a href="/account" id="sidebar-account-link" class={`sidebar-account${isActive(path, '/account') ? ' is-active' : ''}`}>
              <span class="h-8 w-8 rounded-xl border border-neutral-700/10 shrink-0 flex items-center justify-center bg-neutral-100 dark:bg-white/5">
                <Icon name="account" />
              </span>
              <div class="min-w-0">
                <p class="text-sm font-medium text-neutral-700 dark:text-white truncate">
                  <span id="sidebar-username">{user.username}</span>
                </p>
                <p id="sidebar-description" class="text-xs text-neutral-600 dark:text-neutral-400 truncate">
                  {user.email || user.description || 'Panel user'}
                </p>
              </div>
            </a>
            <form method="post" action="/logout">
              <button type="submit" id="sidebar-logout-link" class="sidebar-logout">
                <Icon name="logout" />
                <span>Logout</span>
              </button>
            </form>
          </div>
        </div>
      </div>

      <div id="colcont" class="lg:pl-56">
        <div class="fixed top-0 left-0 lg:left-56 right-0 z-40 flex h-16 shrink-0 items-center gap-x-4 bg-white/8 dark:bg-[#141414]/8 backdrop-blur-xl border-b border-neutral-200/30 dark:border-white/5 px-4 sm:gap-x-6">
          <div class="flex flex-1 gap-x-4 self-stretch lg:gap-x-6">
            <div class="relative flex flex-1 flex-col justify-center">
              <p class="text-sm font-medium text-neutral-700 dark:text-neutral-200 truncate">{title}</p>
            </div>
            <form method="get" action="/search" class="topbar-search" role="search">
              <input
                name="q"
                type="search"
                placeholder="Search servers, users, nodes…"
                aria-label="Search"
                maxlength={100}
                value={path === '/search' ? undefined : ''}
              />
            </form>
          </div>
        </div>
        <div id="page-content" class="flex-1 p-6 overflow-y-auto pt-24">{children}</div>
        <footer class="panel-footer">
          <a href="https://github.com/airlinklabs/panel" target="_blank" rel="noopener noreferrer">
            Built by Airlink on GitHub
          </a>
        </footer>
      </div>
    </>
  );
}

function GuestShell({
  title,
  settings,
  path,
  children,
}: Required<Pick<LayoutProps, 'title' | 'settings' | 'path'>> & { children?: Child }) {
  return (
    <main class="auth-split">
      <div class={`auth-panel${path.startsWith('/setup') ? ' auth-panel-wide' : ''}`}>
        <div class="auth-brand">
          <img src={assetUrl(settings.logo, '/assets/logo.png')} alt="" />
          <span class="text-sm font-semibold text-neutral-700 dark:text-neutral-200">{settings.title || config.appName}</span>
          <span class="codename-badge">{settings.codename || config.codename}</span>
        </div>
        <h1 class="sr-only">{title}</h1>
        {children}
        <footer class="panel-footer">
          <a href="https://github.com/airlinklabs/panel" target="_blank" rel="noopener noreferrer">
            Built by Airlink on GitHub
          </a>
        </footer>
      </div>
      <div class="auth-image" aria-hidden="true" />
    </main>
  );
}

/** Shared shell: v1's classic sidebar/topbar for sessions, split-screen for guests. */
export function Layout({ title, user, settings = defaultPanelSettings, path = '/', children }: LayoutProps) {
  const links = appearanceCssUrlsSync(settings);
  const favicon = assetUrl(settings.favicon, '/favicon.ico');
  return (
    <html class="h-full js-loading" lang={settings.language || 'en'}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{settings.title || config.appName} - {title}</title>
        <link rel="stylesheet" href="/styles.css" />
        <link rel="stylesheet" href="/layout-animations.css" />
        <link rel="stylesheet" href="/hide-scrollbars.css" />
        <link rel="stylesheet" href={`/v2.css?v=${V2_CSS_VERSION}`} />
        <link rel="icon" href={favicon} type="image/x-icon" />
        <link rel="shortcut icon" href={favicon} type="image/x-icon" />
        {links.light && <link rel="stylesheet" href={links.light} id="light-theme-css" data-theme-mode="light" />}
        {links.dark && <link rel="stylesheet" href={links.dark} id="dark-theme-css" data-theme-mode="dark" />}
        <link rel="preconnect" href="https://api.fontshare.com" />
        <link href="https://api.fontshare.com/v2/css?f[]=general-sans@500,300,600,400,700&display=swap" rel="stylesheet" />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body class="bg-neutral-50 dark:bg-[#141414] h-full text-neutral-800 dark:text-white" style="font-family: 'General Sans', sans-serif;">
        <Modal />
        <ContextMenu />
        <Notifications isAdmin={Boolean(user?.isAdmin)} />
        {user ? (
          <AuthenticatedShell title={title} user={user} settings={settings} path={path}>{children}</AuthenticatedShell>
        ) : (
          <GuestShell title={title} settings={settings} path={path}>{children}</GuestShell>
        )}

        {/* The light/dark switch lives on the account (profile) page. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_TOGGLE }} />
        <script dangerouslySetInnerHTML={{ __html: EDITOR_STATE_CLEANUP }} />
      </body>
    </html>
  );
}
