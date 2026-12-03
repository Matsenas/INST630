// The lens picker's sliding switch. The options stay real radio buttons, so clicking a side, tapping
// it and the arrow keys all work as usual; this adds dragging the thumb from one side to the other.
// The thumb's position is the CSS variable --thumb on the track: 0 for the first option, 1 for the
// second, and a fraction in between while it is being dragged.

const DRAG_THRESHOLD = 4; // px of sideways movement before a press counts as a drag

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export class LensSwitch {
  /** onPick(value) is called when a drag ends on a new option; clicks and keys fire the radios' own change events. */
  constructor(track, { onPick }) {
    this.track = track;
    this.inputs = [...track.querySelectorAll('input[type="radio"]')];
    this.onPick = onPick;
    this.press = null;
    this.dragging = false;

    track.addEventListener('pointerdown', (event) => this.down(event));
    track.addEventListener('pointermove', (event) => this.move(event));
    track.addEventListener('pointerup', (event) => this.up(event));
    track.addEventListener('pointercancel', () => this.cancel());
    // The click that ends a drag would otherwise re-select the side the drag started on.
    track.addEventListener('click', (event) => {
      if (this.swallowClick) event.preventDefault();
    }, true);
  }

  /** Moves the thumb to an option and checks its radio button (without firing change). */
  show(value) {
    const index = this.inputs.findIndex((input) => input.value === value);
    if (index < 0) return;
    this.inputs[index].checked = true;
    this.track.style.setProperty('--thumb', index);
  }

  /** Where the pointer puts the thumb's centre, from 0 (first option) to inputs.length − 1. */
  positionAt(event) {
    const { left, width } = this.track.getBoundingClientRect();
    const slot = width / this.inputs.length;
    return clamp((event.clientX - left - slot / 2) / slot, 0, this.inputs.length - 1);
  }

  down(event) {
    if (event.button !== 0) return;
    this.press = { x: event.clientX, id: event.pointerId };
  }

  move(event) {
    if (!this.press || event.pointerId !== this.press.id) return;
    if (!this.dragging) {
      if (Math.abs(event.clientX - this.press.x) < DRAG_THRESHOLD) return;
      this.dragging = true;
      this.track.setPointerCapture(event.pointerId);
      this.track.classList.add('is-dragging');
    }
    const position = this.positionAt(event);
    this.track.style.setProperty('--thumb', position);
    const near = Math.round(position);
    this.inputs.forEach((input, i) => input.closest('label').classList.toggle('is-near', i === near));
  }

  up(event) {
    if (!this.dragging) {
      this.press = null;
      return;
    }
    const { value } = this.inputs[Math.round(this.positionAt(event))];
    this.end();
    // Swallow the click that follows this pointerup, then stop swallowing.
    this.swallowClick = true;
    setTimeout(() => { this.swallowClick = false; }, 0);
    // The thumb glides from where it was let go to the nearer side (its CSS transition is back on).
    this.show(value);
    this.onPick(value);
  }

  cancel() {
    if (!this.dragging) {
      this.press = null;
      return;
    }
    this.end();
    this.show(this.inputs.find((input) => input.checked)?.value);
  }

  end() {
    this.press = null;
    this.dragging = false;
    this.track.classList.remove('is-dragging');
    this.inputs.forEach((input) => input.closest('label').classList.remove('is-near'));
  }
}
