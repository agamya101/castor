# Castor

A small chat page for the Gemini API. It runs on your own API key, with no server and no build step.

**Open it:** https://agamya101.github.io/castor/

Castor and Pollux are the two bright stars of the Gemini constellation. In the chat, the blue star is you and the orange star is Gemini.

## Features

- Streaming replies, with stop and try again
- Every Gemini chat model your key can use
- Speed setting: Fast, Balanced or Deep, which controls how long the model thinks first
- Images, PDFs and text or code files as attachments (14 MB per message)
- Code blocks with copy, tables, and LaTeX maths
- Saved chats, custom instructions, light and dark themes, mobile layout

## Use it

1. Create a key in [Google AI Studio](https://aistudio.google.com/apikey).
2. Open the page, choose **Add key**, and paste it in.

## Where your data goes

- The key and chats are stored in your browser. The key is not in this repository, so never commit one.
- Messages go directly from your browser to `generativelanguage.googleapis.com`. A content security policy blocks connections to anywhere else.
- On Google's free tier, Google may use your messages to improve its products. Don't paste anything private.
- On a shared computer, turn off **Remember the key on this device**.
- Attachments are kept only until you reload the page.

## Run it locally

```sh
python -m http.server 8000
```

Then open http://localhost:8000.

This is an independent project and is not affiliated with Google.
