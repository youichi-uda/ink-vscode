// The webview stores a serializable model, including Ink runtime and rewind snapshots.
// It is sent and stored again after every choice, so only the latest steps are kept.
const SAVED_REWIND_STEPS = 50;

export function attachPanelPersistence(owner: any) {
    const webview = owner.panel.webview, send = webview.postMessage.bind(webview), handle = owner.handleMessage.bind(owner);
    owner.inkSaved = null;
    owner.inkCapture = function () {
        if (owner.constructor.viewType !== 'inkPreview')
            return owner.inkSaved;
        // A story that failed before its first line has no view, but can be started again
        if (owner.story && (owner.previewView || owner.inkError)) {
            if (owner.inkCompiledStory !== owner.story) {
                owner.inkCompiled = owner.story.ToJson();
                owner.inkCompiledStory = owner.story;
            }
            owner.inkSaved = { version: 1, documentUri: owner.documentUri, mainFile: owner.mainFile, compiled: owner.inkCompiled, state: owner.story.state.ToJson(), view: owner.previewView, history: owner.rewindHistory.slice(-SAVED_REWIND_STEPS), error: owner.inkError };
        }
        else {
            owner.inkSaved = owner.inkError ? { version: 1, documentUri: owner.documentUri, mainFile: owner.mainFile, error: owner.inkError } : null;
        }
        return owner.inkSaved;
    };
    webview.postMessage = function (message: any) {
        if (message.type === 'error')
            owner.inkError = message.message;
        else if (message.type === 'story' || message.type === 'clear')
            owner.inkError = null;
        if (message.type === 'graph' || message.type === 'statistics') {
            owner.inkSaved = { version: 1, message };
            // Drawing the page again resets zoom and scroll position
            message = { ...message, inkRestoreUi: true };
        }
        return send({ ...message, inkSnapshot: owner.inkCapture() });
    };
    owner.handleMessage = function (message: any) {
        if (message.type === 'inkReady') {
            const saved = owner.inkCapture();
            if (saved) {
                const data = saved.view ? { ...saved.view, replaceOutput: true, canRewind: owner.rewindHistory.length > 0 } : saved.message || { type: 'clear' };
                send({ ...data, inkSnapshot: saved, inkRestoreUi: true });
                if (saved.error)
                    send({ type: 'error', message: saved.error, canRewind: owner.rewindHistory.length > 0 });
                // The project may have changed since the content was saved
                if (saved.message)
                    owner.refresh(true);
                return;
            }
            if (owner.inkRestoreError)
                return send({ type: 'error', message: owner.inkRestoreError });
            if (owner.constructor.viewType !== 'inkPreview')
                return owner.refresh();
            return;
        }
        return handle(message);
    };
}
export function restorePanelState(owner: any, state: any) {
    const saved = state?.inkSnapshot;
    if (!saved)
        return;
    try {
        if (saved.version !== 1)
            throw new Error('Unsupported saved panel version');
        owner.documentUri = saved.documentUri;
        owner.mainFile = saved.mainFile;
        owner.inkError = saved.error || null;
        if (owner.constructor.viewType === 'inkPreview' && (saved.compiled || !saved.error)) {
            const Story = (new (require("inkjs/compiler/Compiler").Compiler)('-> END').Compile()).constructor;
            owner.story = new Story(saved.compiled);
            owner.story.state.LoadJson(saved.state);
            owner.previewView = saved.view;
            owner.previewOutput = saved.view === null && saved.error ? [] : saved.view.output;
            owner.rewindHistory = saved.history || [];
            owner.inkCompiled = saved.compiled;
            owner.inkCompiledStory = owner.story;
        }
        owner.inkSaved = saved;
    }
    catch (error: any) {
        owner.inkRestoreError = 'Cannot restore Ink panel: ' + error.message;
    }
}
