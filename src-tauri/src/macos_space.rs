//! macOS の仮想デスクトップ（操作スペース）追従・ウィンドウ呼び寄せ機能
//!
//! 別スペースに配置されたメインウィンドウに対し、Dock アイコンクリック（`RunEvent::Reopen`）
//! および `Cmd + Tab` 等によるアプリアクティブ化（`NSApplicationDidBecomeActiveNotification`）
//! を統一的に処理し、現在のアクティブスペースへ安全に呼び寄せる。

/// ウィンドウ呼び寄せを発生させたトリガー種別
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SpaceSummonTrigger {
    /// `Cmd + Tab` 等によるアプリ全体のアクティブ化
    AppActivated,
    /// Dock アイコンクリックによる再アクティブ化（`RunEvent::Reopen`）
    DockReopen,
}

/// 呼び寄せ可否の判定に用いるウィンドウおよびアプリの状態スナップショット
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WindowSpaceState {
    pub is_fullscreen: bool,
    pub is_app_hidden: bool,
    pub is_miniaturized: bool,
    pub is_visible: bool,
    pub is_on_active_space: bool,
}

/// 状態とトリガーに応じて実行すべきウィンドウ操作
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WindowSpaceAction {
    /// 何も行わない（フルスクリーン中・非表示中・既に現在スペース上など）
    NoOp,
    /// 最小化中のウィンドウを `MoveToActiveSpace` 保証のもと現在スペースへ復帰させる
    DeminiaturizeToActiveSpace,
    /// 別スペースにある可視ウィンドウを現在スペースへ再配置し前面化する
    MoveToActiveSpaceAndOrderFront,
}

/// ウィンドウ状態とトリガー種別から安全なスペース移動アクションを決定する
pub(crate) fn decide_window_space_action(
    state: WindowSpaceState,
    trigger: SpaceSummonTrigger,
) -> WindowSpaceAction {
    // ネイティブフルスクリーン中およびアプリ非表示中は OS のスペース・表示制御を壊さないよう何もしない
    if state.is_fullscreen || state.is_app_hidden {
        return WindowSpaceAction::NoOp;
    }

    // 最小化中は Dock クリック時のみ現在スペースへ復帰させ、Cmd + Tab では最小化状態を維持する
    if state.is_miniaturized {
        return match trigger {
            SpaceSummonTrigger::DockReopen => WindowSpaceAction::DeminiaturizeToActiveSpace,
            SpaceSummonTrigger::AppActivated => WindowSpaceAction::NoOp,
        };
    }

    // 非表示ウィンドウを意図せず表示しない
    if !state.is_visible {
        return WindowSpaceAction::NoOp;
    }

    // 既に現在のアクティブスペース上にある場合は再配置せず、チラつきや外部ツールとの競合を防ぐ
    if state.is_on_active_space {
        return WindowSpaceAction::NoOp;
    }

    WindowSpaceAction::MoveToActiveSpaceAndOrderFront
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use super::{
        SpaceSummonTrigger, WindowSpaceAction, WindowSpaceState, decide_window_space_action,
    };
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::AnyObject;
    use objc2::{DeclaredClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_app_kit::{
        NSApplication, NSApplicationDidBecomeActiveNotification, NSWindow,
        NSWindowCollectionBehavior, NSWindowStyleMask,
    };
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSObject, NSObjectProtocol};
    use std::cell::{Cell, RefCell};
    use tauri::Manager;

    const MAIN_WINDOW_LABEL: &str = "main";

    thread_local! {
        // アプリ終了までオブザーバーの寿命をメインスレッド上で安全に保持する
        static ACTIVE_SPACE_OBSERVER: RefCell<Option<Retained<PaneGlideSpaceActivationObserver>>> =
            const { RefCell::new(None) };
        // 再配置処理中の通知再入を防ぐフラグ
        static IS_REPOSITIONING: Cell<bool> = const { Cell::new(false) };
    }

    /// 再配置処理中の再入を防ぐ RAII ガード
    struct RepositioningGuard;

    impl RepositioningGuard {
        fn try_enter() -> Option<Self> {
            IS_REPOSITIONING.with(|flag| {
                if flag.get() {
                    None
                } else {
                    flag.set(true);
                    Some(Self)
                }
            })
        }
    }

    impl Drop for RepositioningGuard {
        fn drop(&mut self) {
            IS_REPOSITIONING.with(|flag| flag.set(false));
        }
    }

    /// 既存の collectionBehavior から排他フラグ（CanJoinAllSpaces）を除外し MoveToActiveSpace を付与する
    pub(crate) fn compute_move_to_active_space_behavior(
        current: NSWindowCollectionBehavior,
    ) -> NSWindowCollectionBehavior {
        let mut next = current;
        next.remove(NSWindowCollectionBehavior::CanJoinAllSpaces);
        next.insert(NSWindowCollectionBehavior::MoveToActiveSpace);
        next
    }

    /// NSWindow がネイティブフルスクリーン中か判定する
    fn is_window_fullscreen(ns_window: &NSWindow) -> bool {
        ns_window
            .styleMask()
            .contains(NSWindowStyleMask::FullScreen)
    }

    /// ネイティブフルスクリーン中でない場合に限り MoveToActiveSpace フラグを安全に適用する
    fn ensure_move_to_active_space_behavior(ns_window: &NSWindow) {
        if is_window_fullscreen(ns_window) {
            return;
        }
        let current = ns_window.collectionBehavior();
        let next = compute_move_to_active_space_behavior(current);
        if next != current {
            ns_window.setCollectionBehavior(next);
        }
    }

    /// WebviewWindow から NSWindow の参照を取得してクロージャへ渡す
    fn with_ns_window<T>(
        window: &tauri::WebviewWindow,
        f: impl FnOnce(&NSWindow) -> T,
    ) -> Result<T, String> {
        let raw_window = window
            .ns_window()
            .map_err(|err| format!("ネイティブウィンドウの取得に失敗しました: {err}"))?;
        if raw_window.is_null() {
            return Err("ネイティブウィンドウのポインタが無効です".to_string());
        }
        let ns_window = unsafe { &*(raw_window.cast::<NSWindow>()) };
        Ok(f(ns_window))
    }

    /// 起動時等にメインウィンドウへ `MoveToActiveSpace` を適用する
    pub fn configure_window_move_to_active_space(
        window: &tauri::WebviewWindow,
    ) -> Result<(), String> {
        if MainThreadMarker::new().is_none() {
            return Err("メインスレッド外でウィンドウのスペース設定が呼ばれました".to_string());
        }
        autoreleasepool(|_| {
            with_ns_window(window, |ns_window| {
                ensure_move_to_active_space_behavior(ns_window);
            })
        })
    }

    /// メインスレッド上でメインウィンドウの状態を確認し、必要に応じて現在スペースへ呼び寄せる
    fn summon_main_window_on_main_thread(
        app: &tauri::AppHandle,
        trigger: SpaceSummonTrigger,
    ) -> Result<(), String> {
        let Some(_reposition_guard) = RepositioningGuard::try_enter() else {
            return Ok(());
        };

        let mtm = MainThreadMarker::new().ok_or_else(|| {
            "メインスレッド以外からウィンドウのスペース移動が呼ばれました".to_string()
        })?;

        let Some(main_window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
            return Ok(());
        };

        autoreleasepool(|_| {
            let ns_app = NSApplication::sharedApplication(mtm);
            let is_app_hidden = ns_app.isHidden();

            with_ns_window(&main_window, |ns_window| {
                let state = WindowSpaceState {
                    is_fullscreen: is_window_fullscreen(ns_window),
                    is_app_hidden,
                    is_miniaturized: ns_window.isMiniaturized(),
                    is_visible: ns_window.isVisible(),
                    is_on_active_space: ns_window.isOnActiveSpace(),
                };

                match decide_window_space_action(state, trigger) {
                    WindowSpaceAction::NoOp => {}
                    WindowSpaceAction::DeminiaturizeToActiveSpace => {
                        ensure_move_to_active_space_behavior(ns_window);
                        ns_window.deminiaturize(None);
                        ns_window.makeKeyAndOrderFront(None);
                    }
                    WindowSpaceAction::MoveToActiveSpaceAndOrderFront => {
                        ensure_move_to_active_space_behavior(ns_window);
                        // 既に別スペースで可視状態のまま残ったウィンドウを再配置するため一度画面リストから外してから前面化する
                        ns_window.orderOut(None);
                        ns_window.makeKeyAndOrderFront(None);
                    }
                }
            })
        })
    }

    /// Dock アイコンクリック時（`RunEvent::Reopen`）にメインウィンドウを現在スペースへ呼び寄せる
    pub fn handle_dock_reopen(app: &tauri::AppHandle) -> Result<(), String> {
        if MainThreadMarker::new().is_some() {
            return summon_main_window_on_main_thread(app, SpaceSummonTrigger::DockReopen);
        }

        let app_for_main = app.clone();
        app.run_on_main_thread(move || {
            if let Err(err) =
                summon_main_window_on_main_thread(&app_for_main, SpaceSummonTrigger::DockReopen)
            {
                eprintln!("Dock 再アクティブ化時のウィンドウ移動に失敗しました: {err}");
            }
        })
        .map_err(|err| {
            format!("Dock 再アクティブ化処理のメインスレッド委譲に失敗しました: {err}")
        })
    }

    struct SpaceObserverIvars {
        app_handle: tauri::AppHandle,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = SpaceObserverIvars]
        struct PaneGlideSpaceActivationObserver;

        unsafe impl NSObjectProtocol for PaneGlideSpaceActivationObserver {}

        impl PaneGlideSpaceActivationObserver {
            #[unsafe(method(handleApplicationDidBecomeActive:))]
            fn handle_application_did_become_active(&self, _notification: &NSNotification) {
                if let Err(err) = summon_main_window_on_main_thread(
                    &self.ivars().app_handle,
                    SpaceSummonTrigger::AppActivated,
                ) {
                    eprintln!("アプリアクティブ化時のウィンドウ移動に失敗しました: {err}");
                }
            }
        }
    );

    impl PaneGlideSpaceActivationObserver {
        fn new(mtm: MainThreadMarker, app_handle: tauri::AppHandle) -> Retained<Self> {
            let this = mtm
                .alloc::<Self>()
                .set_ivars(SpaceObserverIvars { app_handle });
            unsafe { msg_send![super(this), init] }
        }
    }

    /// メインスレッド上で `NSApplicationDidBecomeActiveNotification` の購読を開始する
    fn start_observer_on_main_thread(app_handle: tauri::AppHandle) -> Result<(), String> {
        let mtm = MainThreadMarker::new().ok_or_else(|| {
            "メインスレッド外でスペース追従オブザーバーの初期化が呼ばれました".to_string()
        })?;

        autoreleasepool(|_| {
            let center = NSNotificationCenter::defaultCenter();
            let ns_app = NSApplication::sharedApplication(mtm);

            if let Some(prev) = ACTIVE_SPACE_OBSERVER.with(|slot| slot.borrow_mut().take()) {
                let prev_obj: &AnyObject = &prev;
                unsafe {
                    center.removeObserver(prev_obj);
                }
            }

            let observer = PaneGlideSpaceActivationObserver::new(mtm, app_handle);
            let observer_obj: &AnyObject = &observer;
            let app_obj: &AnyObject = &ns_app;
            let selector = sel!(handleApplicationDidBecomeActive:);

            unsafe {
                center.addObserver_selector_name_object(
                    observer_obj,
                    selector,
                    Some(NSApplicationDidBecomeActiveNotification),
                    Some(app_obj),
                );
            }

            ACTIVE_SPACE_OBSERVER.with(|slot| {
                *slot.borrow_mut() = Some(observer);
            });
            Ok(())
        })
    }

    /// メインスレッド上でアクティブ化通知オブザーバーの購読を解除する
    fn stop_observer_on_main_thread() {
        if MainThreadMarker::new().is_none() {
            return;
        }
        autoreleasepool(|_| {
            if let Some(observer) = ACTIVE_SPACE_OBSERVER.with(|slot| slot.borrow_mut().take()) {
                let center = NSNotificationCenter::defaultCenter();
                let observer_obj: &AnyObject = &observer;
                unsafe {
                    center.removeObserver(observer_obj);
                }
            }
        });
    }

    /// `NSApplicationDidBecomeActiveNotification` 監視の寿命を管理する構造体
    pub struct MacosSpaceWatcherState {
        app_handle: tauri::AppHandle,
    }

    impl MacosSpaceWatcherState {
        /// アプリアクティブ化通知の監視を開始する
        pub fn start(app: &tauri::AppHandle) -> Result<Self, String> {
            if MainThreadMarker::new().is_some() {
                start_observer_on_main_thread(app.clone())?;
                return Ok(Self {
                    app_handle: app.clone(),
                });
            }

            let app_for_main = app.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            app.run_on_main_thread(move || {
                let res = start_observer_on_main_thread(app_for_main);
                let _ = tx.send(res);
            })
            .map_err(|err| {
                format!("スペース追従オブザーバーのメインスレッド初期化に失敗しました: {err}")
            })?;

            match rx.recv() {
                Ok(Ok(())) => Ok(Self {
                    app_handle: app.clone(),
                }),
                Ok(Err(err)) => Err(err),
                Err(err) => Err(format!(
                    "スペース追従オブザーバーの初期化結果受信に失敗しました: {err}"
                )),
            }
        }
    }

    impl Drop for MacosSpaceWatcherState {
        fn drop(&mut self) {
            if MainThreadMarker::new().is_some() {
                stop_observer_on_main_thread();
            } else {
                let _ = self.app_handle.run_on_main_thread(|| {
                    stop_observer_on_main_thread();
                });
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod fallback_impl {
    pub struct MacosSpaceWatcherState;

    impl MacosSpaceWatcherState {
        pub fn start(_app: &tauri::AppHandle) -> Result<Self, String> {
            Ok(Self)
        }
    }

    pub fn configure_window_move_to_active_space(
        _window: &tauri::WebviewWindow,
    ) -> Result<(), String> {
        Ok(())
    }

    pub fn handle_dock_reopen(_app: &tauri::AppHandle) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub use macos_impl::{
    MacosSpaceWatcherState, configure_window_move_to_active_space, handle_dock_reopen,
};
#[cfg(not(target_os = "macos"))]
pub use fallback_impl::{
    MacosSpaceWatcherState, configure_window_move_to_active_space, handle_dock_reopen,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn base_visible_other_space_state() -> WindowSpaceState {
        WindowSpaceState {
            is_fullscreen: false,
            is_app_hidden: false,
            is_miniaturized: false,
            is_visible: true,
            is_on_active_space: false,
        }
    }

    #[test]
    fn decide_moves_visible_window_on_other_space_for_both_triggers() {
        let state = base_visible_other_space_state();
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::AppActivated),
            WindowSpaceAction::MoveToActiveSpaceAndOrderFront
        );
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::DockReopen),
            WindowSpaceAction::MoveToActiveSpaceAndOrderFront
        );
    }

    #[test]
    fn decide_skips_when_already_on_active_space() {
        let state = WindowSpaceState {
            is_on_active_space: true,
            ..base_visible_other_space_state()
        };
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::AppActivated),
            WindowSpaceAction::NoOp
        );
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::DockReopen),
            WindowSpaceAction::NoOp
        );
    }

    #[test]
    fn decide_skips_fullscreen_window_for_both_triggers() {
        let state = WindowSpaceState {
            is_fullscreen: true,
            ..base_visible_other_space_state()
        };
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::AppActivated),
            WindowSpaceAction::NoOp
        );
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::DockReopen),
            WindowSpaceAction::NoOp
        );
    }

    #[test]
    fn decide_skips_when_application_is_hidden() {
        let state = WindowSpaceState {
            is_app_hidden: true,
            ..base_visible_other_space_state()
        };
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::AppActivated),
            WindowSpaceAction::NoOp
        );
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::DockReopen),
            WindowSpaceAction::NoOp
        );
    }

    #[test]
    fn decide_handles_miniaturized_window_differently_by_trigger() {
        // 最小化中は Cmd + Tab で維持し、Dock クリック時のみ現在スペースへ復帰させる
        let state = WindowSpaceState {
            is_miniaturized: true,
            is_visible: false,
            is_on_active_space: false,
            ..base_visible_other_space_state()
        };
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::AppActivated),
            WindowSpaceAction::NoOp
        );
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::DockReopen),
            WindowSpaceAction::DeminiaturizeToActiveSpace
        );

        // 同一スペース上で最小化中の場合も Dock クリックで復帰・Cmd + Tab で維持
        let same_space_miniaturized = WindowSpaceState {
            is_on_active_space: true,
            ..state
        };
        assert_eq!(
            decide_window_space_action(same_space_miniaturized, SpaceSummonTrigger::AppActivated),
            WindowSpaceAction::NoOp
        );
        assert_eq!(
            decide_window_space_action(same_space_miniaturized, SpaceSummonTrigger::DockReopen),
            WindowSpaceAction::DeminiaturizeToActiveSpace
        );
    }

    #[test]
    fn decide_skips_hidden_non_miniaturized_window() {
        let state = WindowSpaceState {
            is_visible: false,
            is_miniaturized: false,
            ..base_visible_other_space_state()
        };
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::AppActivated),
            WindowSpaceAction::NoOp
        );
        assert_eq!(
            decide_window_space_action(state, SpaceSummonTrigger::DockReopen),
            WindowSpaceAction::NoOp
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn compute_move_to_active_space_behavior_adds_flag_and_strips_exclusive_flag() {
        use objc2_app_kit::NSWindowCollectionBehavior;

        // Default に対して MoveToActiveSpace が付与される
        let from_default = macos_impl::compute_move_to_active_space_behavior(
            NSWindowCollectionBehavior::Default,
        );
        assert!(from_default.contains(NSWindowCollectionBehavior::MoveToActiveSpace));
        assert!(!from_default.contains(NSWindowCollectionBehavior::CanJoinAllSpaces));

        // 排他フラグ CanJoinAllSpaces は除去され、他の既存フラグ（FullScreenPrimary 等）は保持される
        let existing = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenPrimary
            | NSWindowCollectionBehavior::Managed
            | NSWindowCollectionBehavior::ParticipatesInCycle;
        let updated = macos_impl::compute_move_to_active_space_behavior(existing);
        assert!(updated.contains(NSWindowCollectionBehavior::MoveToActiveSpace));
        assert!(!updated.contains(NSWindowCollectionBehavior::CanJoinAllSpaces));
        assert!(updated.contains(NSWindowCollectionBehavior::FullScreenPrimary));
        assert!(updated.contains(NSWindowCollectionBehavior::Managed));
        assert!(updated.contains(NSWindowCollectionBehavior::ParticipatesInCycle));

        // 再適用しても冪等である
        let idempotent = macos_impl::compute_move_to_active_space_behavior(updated);
        assert_eq!(idempotent, updated);
    }
}
