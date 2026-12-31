import { Editor, matchesKey } from '@earendil-works/pi-tui';
import { item } from './tui-components.mjs';

const commands = [
  ['/task', 'Edit shared Task instructions'],
  ['/plan', 'Review or request Task plan options'],
  ['/plan propose', 'Ask for new options'],
  ['/plan choose ', 'LETTER [note] after review'],
  ['/goal', 'Start or resume this Run goal'],
  ['/goal status', 'Read goal status'],
  ['/pause', 'Pause goal continuation'],
  ['/fresh', 'Review replacing this idle Run'],
  ['/cap attach skill ', 'Absolute Skill path'],
  ['/cap detach skill ', 'Absolute Skill path'],
  ['/cap attach mcp ', 'Absolute MCP config path'],
  ['/cap detach mcp ', 'Absolute MCP config path'],
  ['/stop', 'Review stopping this Run'],
];

// Each Run gets a fresh editor, including its undo stack and paste markers.
// Only the expanded text and literal flag survive a switch to another Run.
export class RunComposer extends Editor {
  constructor(app, id) {
    super(app.tui, { borderColor: line => app.style('dim', line),
      selectList: { selectedPrefix: t => t, selectedText: t => t, description: t => t, scrollInfo: t => t, noMatch: t => t } },
      { paddingX: 1 });
    this.disableSubmit = true;
    this.app = app;
    this.runId = id;
    this.key = 'chat:'+id;
    const draft = app.drafts.get(this.key);
    this.literal = draft?.literal ?? false;
    this.setText(draft?.text ?? '');
    this.choice = 0;
    this.onChange = () => {
      this.choice = 0;
      if (!this.getExpandedText().startsWith('/')) this.literal = false;
      this.saveDraft();
      app.render();
    };
  }
  saveDraft() {
    const text = this.getExpandedText();
    if (text) this.app.drafts.set(this.key, { text, literal: this.literal });
    else this.app.drafts.delete(this.key);
  }
  render(width) {
    const lines = super.render(width);
    if (!this.getText() && width >= 20) {
      const hint = this.app.run?.execution?.mode !== 'interactive' ? 'Message this Run' :
        width < 44 ? 'Message or /' : 'Message this Run or type / for commands';
      // Keep the native cursor marker (including its IME position) intact.
      lines[1] = lines[1].trimEnd() + ' ' + this.app.style('dim', hint);
    }
    return lines;
  }
  get command() {
    const text = this.getExpandedText();
    return this.app.run.execution?.mode === 'interactive' && !this.literal && text.startsWith('/') && !text.startsWith('//');
  }
  get matches() {
    if (!this.command) return [];
    const text = this.getText();
    return commands.filter(([name]) => name.startsWith(text));
  }
  suggestions() {
    const choices = this.matches;
    if (!choices.length) return [];
    const count = this.app.terminal.rows < 24 ? 2 : 4;
    const start = Math.max(0, this.choice - count + 1);
    const rows = choices.slice(start, start + count).map(([name, hint]) =>
      item(name, name, () => this.complete(name), { right: hint, compact: true, tone: 'accent' }));
    this.app.suggestions.selected = choices[this.choice][0];
    return rows;
  }
  complete(name) {
    this.setText(name);
    this.app.tui.setFocus(this);
  }
  handleInput(data) {
    // Bracketed paste cannot turn a path or a pasted /stop into an operation.
    if (data.includes('\x1b[200~') && !this.getText()) this.literal = true;
    super.handleInput(data);
  }
  keypress(data) {
    const choices = this.matches;
    if (matchesKey(data, 'escape') && this.command) {
      this.literal = true; this.saveDraft(); this.app.render(); return true;
    }
    if (choices.length) {
      if (matchesKey(data, 'up') || matchesKey(data, 'down')) {
        this.choice = (this.choice + (matchesKey(data, 'up') ? -1 : 1) + choices.length) % choices.length;
        this.app.render(); return true;
      }
      if (matchesKey(data, 'tab')) { this.complete(choices[this.choice][0]); return true; }
    }
    if (matchesKey(data, 'shift+enter') || matchesKey(data, 'alt+enter') || matchesKey(data, 'ctrl+j') || data === '\n') {
      this.insertTextAtCursor('\n'); return true;
    }
    if (matchesKey(data, 'enter') || matchesKey(data, 'ctrl+s') || matchesKey(data, 'ctrl+enter')) {
      this.app.invoke(() => this.submit()); return true;
    }
    return false;
  }
  async submit() {
    const app = this.app, id = this.runId, text = this.getExpandedText();
    if (app.run?.id !== id || this !== app.composer) throw new Error('Run changed. Review the input target.');
    if (!text) { app.runEditor(); return; }
    app.error = ''; app.notice = '';
    if (this.command) {
      const name = this.matches[this.choice]?.[0];
      // An incomplete prefix only fills the command. It never executes a guess.
      if (name && name !== text) { this.complete(name); return; }
      await app.executeRunCommand(id, text);
    } else {
      const escape = !this.literal && text.startsWith('//') && app.run.execution?.mode === 'interactive';
      await app.sendInput(id, escape ? text.slice(1) : text);
    }
    this.setText('');
  }
}
