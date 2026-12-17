# qloop

A calm terminal coding agent powered by [Groq](https://groq.com).

qloop works inside one project folder. It can list, read and search files on its own,
but anything that changes something needs your approval first. Secret files such as
`.env` and private keys are locked: qloop never reads them, whatever the model asks.

> Status: early development (phase 1, read-only).

## Requirements

- Node.js 24 or newer
- A Groq API key

## Development

```sh
npm install
npm run dev        # run qloop from source
npm run check      # typecheck, lint and test
npm run build      # compile to dist/
```
