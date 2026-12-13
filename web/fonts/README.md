# Fonts

The interface is designed to use Anthropic Sans, Anthropic Serif, and Anthropic
Mono. Those font files are proprietary brand assets and are **not** part of
this repository or its releases.

If you have a license for them, place the `.woff2` files in this directory
using the names referenced by `web/styles.css` (`AnthropicSans-Roman.woff2`,
`AnthropicSans-Italic.woff2`, and so on). Otherwise the UI automatically falls
back to the system font stack defined in the stylesheet.

Never commit or redistribute font files you are not licensed to share.
