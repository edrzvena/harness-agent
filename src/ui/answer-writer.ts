/**
 * Writes streamed answer text indented and word-wrapped, as it arrives.
 * Words are emitted as soon as they end, so there is no fake typing delay
 * and no re-rendering. Leading spaces on a line (code indentation) are kept.
 */
export class AnswerWriter {
  readonly #write: (text: string) => void;
  readonly #width: number;
  readonly #indent: string;
  #column = 0;
  #word = "";
  #space = "";

  constructor(write: (text: string) => void, columns: number, indent = "  ") {
    this.#write = write;
    this.#indent = indent;
    this.#width = Math.max(20, columns - indent.length - 1);
  }

  push(chunk: string): void {
    for (const char of chunk) {
      if (char === "\n") {
        this.#flushWord();
        this.#space = "";
        this.#write("\n");
        this.#column = 0;
      } else if (char === " " || char === "\t") {
        this.#flushWord();
        this.#space += char === "\t" ? "  " : " ";
      } else {
        this.#word += char;
      }
    }
  }

  /** Flushes the last word and ends the line. */
  finish(): void {
    this.#flushWord();
    if (this.#column > 0) this.#write("\n");
    this.#column = 0;
    this.#space = "";
  }

  #flushWord(): void {
    if (this.#word === "") return;
    let word = this.#word;
    let space = this.#space;
    this.#word = "";
    this.#space = "";

    // Wrap before a word that does not fit; the space before it is dropped.
    if (this.#column > 0 && this.#column + space.length + word.length > this.#width) {
      this.#write("\n");
      this.#column = 0;
      space = "";
    }
    if (this.#column === 0) this.#write(this.#indent);
    this.#write(space);
    this.#column += space.length;

    // Hard-break words longer than the remaining line.
    while (this.#column + word.length > this.#width) {
      const room = this.#width - this.#column;
      if (room > 0) this.#write(word.slice(0, room));
      word = room > 0 ? word.slice(room) : word;
      this.#write(`\n${this.#indent}`);
      this.#column = 0;
    }
    this.#write(word);
    this.#column += word.length;
  }
}
