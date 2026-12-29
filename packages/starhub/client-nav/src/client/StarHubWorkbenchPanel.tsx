/**
 * StarHub 工作台主面板(工作台 iframe 搬入)。
 *
 * 资产实例操作页不再是独立 webview 窗口 / 新标签页,而是本面板内的一个标签页:
 * 标签条一页一签(点签切换、× 关页),内容区用**同源 iframe** 承载
 * `/starhub-react/` 独立程序。iframe 与主壳同源,因此工作台内的
 * `tauriInvoke` / `tauriListen` 经同一套宿主桥(fetch + SSE)打到 sidecar,
 * 113 个调用点零改动。
 *
 * v0.140.4 起**一页一个常驻 iframe**(非活动页 visibility:hidden):此前单个
 * iframe 换 `src` 会触发整页导航,切回资产时工作台里的查询标签、滚动位置、
 * 连接与未保存草稿全部重来。
 *
 * 独立主面板用于没有会话或右侧栏服务的情况,挂在 `main` keyed 槽。
 * 右侧栏由 DSH 管理标签与关闭交互,两种布局共用 iframe 渲染。
 *
 * 标签交互:v0.141.0 起方向键 / Home / End 在标签间移动并同步激活,
 * 关闭钮常显但降低不透明度;中键单击标签也可关页。
 */
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import clsx from 'clsx'
import type { PropsRuntime, InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: the 'main' SlotMap row (declared by ui-layout).
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SessionId, SnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import { IconCloseOutlineMedium, IconLoadingOutlineMedium, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'
import { interactionMessages } from './interaction-messages.ts'
import { embeddedWorkbenchUrl, workbenchPageAssetId, type WorkbenchPanelState } from './workbench-panel.ts'
import { listenForWorkbenchQuote, type WorkbenchQuote } from './workbench-reference.ts'
import { notifyWorkbenchActivity } from './workbench-activity.ts'
import { listenForTerminalReference } from './terminal/reference.ts'
import css from './StarHubWorkbenchPanel.module.css'

/** Business face injected by the registration: page writes + the page store. */
export interface StarHubWorkbenchPanelInjected {
  /** 激活一页(点标签)。 */
  activatePage: (key: string) => void
  /** 关一页(标签上的 ×);关掉最后一页 = 面板让回会话视图(index.ts 订阅)。 */
  closePage: (key: string) => void
  /** 无页时的兜底出口:把主面板让回会话视图。 */
  closeWorkbench: () => void
  referenceTerminal?: TerminalReference | undefined
  referenceQuote?: WorkbenchReference | undefined
  trackTerminalFrame?: TerminalFrameTracker | undefined
  hooks: {
    /** 页簿(裸 source,渲染器绑定为 useWorkbench)。 */
    workbench: SnapshotStore<WorkbenchPanelState>
  }
}

/** Full composed props: main-panel runtime share + the injected face. */
export type StarHubWorkbenchPanelProps =
  & PropsRuntime<'main'>
  & InjectFace<StarHubWorkbenchPanelInjected>

/** Bind a specific terminal instance to the conversation that owns its page. */
export type TerminalReference = (assetId: string, terminalSessionId: string, sessionId?: SessionId) => Promise<void>

/** Insert reviewed workbench context into the owning session. */
export type WorkbenchReference = (assetId: string, quote: WorkbenchQuote, sessionId?: SessionId) => Promise<void>

/** Track the most recently shown terminal frame for each asset and conversation. */
export type TerminalFrameTracker = (frame: HTMLIFrameElement, assetId: string, sessionId?: SessionId) => {
  activate: () => void
  dispose: () => void
}

function WorkbenchFrame({ assetId, title, url, index, active = true, referenceTerminal, referenceQuote, trackTerminalFrame, sessionId }: {
  assetId: string
  title: string
  url: string
  index?: number
  active?: boolean
  referenceTerminal?: TerminalReference | undefined
  referenceQuote?: WorkbenchReference | undefined
  trackTerminalFrame?: TerminalFrameTracker | undefined
  sessionId?: SessionId | undefined
}) {
  const [frameState, setFrameState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false)
  const messages = interactionMessages()
  useEffect(() => {
    if (frameState !== 'loading') return
    const timer = window.setTimeout(() => { setFrameState('failed') }, 20_000)
    return () => { window.clearTimeout(timer) }
  }, [frameState, url])
  const retry = (): void => {
    if (frame.current === null) return
    setFrameState('loading')
    frame.current.removeAttribute('data-starhub-ready')
    frame.current.src = url
  }
  const diagnostics = JSON.stringify({
    assetId, title, url, state: frameState, at: new Date().toISOString(),
  }, null, 2)
  const copyDiagnostics = async (): Promise<void> => {
    if (await writeClipboard(diagnostics)) {
      setDiagnosticsCopied(true)
      window.setTimeout(() => { setDiagnosticsCopied(false) }, 1500)
    }
  }
  const frame = useRef<HTMLIFrameElement>(null)
  const tracking = useRef<ReturnType<TerminalFrameTracker>>()
  useEffect(() => {
    if (frame.current === null || referenceTerminal === undefined) return
    return listenForTerminalReference(frame.current, assetId, (id, terminal) => referenceTerminal(id, terminal, sessionId))
  }, [assetId, referenceTerminal, sessionId])
  useEffect(() => {
    if (frame.current === null || referenceQuote === undefined) return
    return listenForWorkbenchQuote(frame.current, quote => referenceQuote(assetId, quote, sessionId))
  }, [assetId, referenceQuote, sessionId])
  useEffect(() => {
    if (frame.current === null) return
    const record = trackTerminalFrame?.(frame.current, assetId, sessionId)
    tracking.current = record
    return () => { record?.dispose() }
  }, [assetId, sessionId, trackTerminalFrame])
  useEffect(() => {
    if (frame.current !== null) notifyWorkbenchActivity(frame.current)
    if (active) tracking.current?.activate()
  }, [active, assetId, sessionId, trackTerminalFrame])
  return (
    <>
      <iframe
        ref={frame}
        id={index === undefined ? undefined : `starhub-panel-${index}`}
        aria-labelledby={index === undefined ? undefined : `starhub-tab-${index}`}
        role={index === undefined ? undefined : 'tabpanel'}
        className={clsx(css.frame, !active && css.frameHidden)}
        title={title}
        src={url}
        allow="clipboard-read; clipboard-write; fullscreen"
        data-starhub-active={active}
        aria-hidden={active ? undefined : true}
        tabIndex={active ? 0 : -1}
        onLoad={event => { setFrameState(event.currentTarget.hasAttribute('data-starhub-ready') ? 'ready' : 'failed') }}
      />
      {active && frameState === 'loading' && (
        <div className={css.frameLoading} role="status">
          <IconLoadingOutlineMedium size={16} className={css.spin} />
          {messages.loadingWorkbench}
        </div>
      )}
      {active && frameState === 'failed' && (
        <div className={clsx(css.frameLoading, css.frameFailed)}>
          <span role="alert">{messages.workbenchLoadFailed}</span>
          <div className={css.frameActions}>
            <button type="button" className={css.emptyAction} onClick={retry}>{messages.retry}</button>
            <button type="button" className={css.emptyAction} onClick={() => void copyDiagnostics()}>
              {diagnosticsCopied ? messages.copied : messages.copyDiagnostics}
            </button>
          </div>
          <details className={css.frameDetails}>
            <summary>{messages.diagnosticsDetails}</summary>
            <pre>{diagnostics}</pre>
          </details>
        </div>
      )}
    </>
  )
}

/** Render one asset inside a native DSH right-sidebar tab. */
export function StarHubSidebarWorkbench({ assetId, title, active, sessionId, referenceTerminal, referenceQuote, trackTerminalFrame }: {
  assetId: string
  title: string
  active: boolean
  sessionId: SessionId
  referenceTerminal: TerminalReference
  referenceQuote: WorkbenchReference
  trackTerminalFrame: TerminalFrameTracker
}) {
  // Keep the iframe URL stable when the host theme changes. Open pages update
  // their theme through the existing BroadcastChannel.
  const [url] = useState(() => embeddedWorkbenchUrl(`/starhub-react/index.html?${new URLSearchParams({ asset: assetId })}`))
  return (
    <div className={css.panel}>
      <div className={css.frameStack}>
        <WorkbenchFrame assetId={assetId} title={title} url={url} active={active} sessionId={sessionId}
          referenceTerminal={referenceTerminal} referenceQuote={referenceQuote} trackTerminalFrame={trackTerminalFrame} />
      </div>
    </div>
  )
}

/**
 * Render the in-shell workbench: tab strip over a same-origin iframe.
 * @param props - main-panel runtime share + injected page writes/store.
 * @returns the panel element, or an empty-state fallback when no page is open.
 */
export function StarHubWorkbenchPanel({
  useWorkbench,
  activatePage,
  closePage,
  closeWorkbench,
  referenceTerminal,
  referenceQuote,
  trackTerminalFrame,
}: StarHubWorkbenchPanelProps): JSX.Element {
  const state = useWorkbench((snapshot) => snapshot)
  const messages = interactionMessages()
  const tabRefs = useRef(new Map<string, HTMLButtonElement>())
  const active = state.pages.find((page) => page.key === state.activeKey)
    ?? state.pages[state.pages.length - 1]

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (active === undefined) return
    const keys = state.pages.map((page) => page.key)
    const current = keys.indexOf(active.key)
    let next: string | undefined
    switch (event.key) {
      case 'ArrowRight':
        next = keys[(current + 1) % keys.length]
        break
      case 'ArrowLeft':
        next = keys[(current - 1 + keys.length) % keys.length]
        break
      case 'Home':
        next = keys[0]
        break
      case 'End':
        next = keys[keys.length - 1]
        break
      default:
        return
    }
    if (next === undefined) return
    event.preventDefault()
    activatePage(next)
    tabRefs.current.get(next)?.focus()
  }

  if (active === undefined) {
    return (
      <div className={css.panel}>
        <div className={css.empty} role="status">
          <span className={css.emptyTitle}>{messages.noOpenWorkbench}</span>
          <span className={css.emptyHint}>{messages.noOpenWorkbenchHint}</span>
          <button type="button" className={css.emptyAction} onClick={closeWorkbench}>{messages.returnToConversation}</button>
        </div>
      </div>
    )
  }

  return (
    <div className={css.panel}>
      <div
        className={css.tabs}
        role="tablist"
        aria-label={messages.workbenchTabs}
        onKeyDown={moveFocus}
      >
        {state.pages.map((page, index) => {
          const isActive = page.key === active.key
          return (
            <span key={page.key} className={clsx(css.tabSlot, isActive && css.tabSlotActive)}>
              <button
                type="button"
                role="tab"
                id={`starhub-tab-${index}`}
                aria-selected={isActive}
                aria-controls={`starhub-panel-${index}`}
                tabIndex={isActive ? 0 : -1}
                ref={(element) => {
                  if (element === null) tabRefs.current.delete(page.key)
                  else tabRefs.current.set(page.key, element)
                }}
                className={clsx(css.tab, isActive && css.active)}
                onClick={() => { activatePage(page.key) }}
                onAuxClick={(event) => {
                  if (event.button !== 1) return
                  event.preventDefault()
                  closePage(page.key)
                }}
              >
                <span className={css.tabLabel}>{page.title}</span>
              </button>
              <button
                type="button"
                aria-label={messages.closeTab(page.title)}
                title={messages.closeTab(page.title)}
                tabIndex={isActive ? 0 : -1}
                className={css.tabClose}
                onClick={() => { closePage(page.key) }}
              >
                <IconCloseOutlineMedium size={12} />
              </button>
            </span>
          )
        })}
      </div>
      <div className={css.frameStack}>
        {/* 一页一个常驻 iframe:切标签只改可见性。此前是单个 iframe 改 src,
            Chromium 会重新导航 —— 页面内查询标签、滚动、连接与草稿整页重来。 */}
        {state.pages.map((page, index) => (
          <WorkbenchFrame key={`${page.key}:${page.url}`}
            assetId={workbenchPageAssetId(page)}
            title={page.title} url={page.url} index={index} active={page.key === active.key}
            referenceTerminal={referenceTerminal} referenceQuote={referenceQuote} trackTerminalFrame={trackTerminalFrame} />
        ))}
      </div>
    </div>
  )
}
