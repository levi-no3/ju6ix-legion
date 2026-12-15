# Third-Party Notices

Ju6ix Legion 1.0 is released under the MIT License (see `LICENSE`). It also
incorporates or derives from the following projects and assets.

## DeepSeek Harness (upstream packages)

Ju6ix Legion 1.0 is an independent project. Parts of the Legion core are ported
from, or based on the architecture of, the DeepSeek Harness packages
(`@deepseek-ai/dsh-*`) and reimplemented for this dependency-free codebase. The
name "DeepSeek Harness" below identifies those upstream packages only; it is
not the name of this application.

```
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Anthropic brand fonts (not included)

A local checkout may contain Anthropic Sans, Anthropic Serif, and Anthropic
Mono font files under `web/fonts/`. These are proprietary brand assets. They
are excluded from this repository and must not be redistributed without a
license from Anthropic. Without them the interface falls back to the system
font stack.

## Microsoft WebView2

The Windows desktop shell uses the Microsoft.Web.WebView2 SDK binaries
(`Microsoft.Web.WebView2.Core.dll`, `Microsoft.Web.WebView2.WinForms.dll`,
`WebView2Loader.dll`) under the terms of the Microsoft WebView2 SDK license.
The WebView2 Runtime itself is installed and serviced by Microsoft. See
<https://learn.microsoft.com/microsoft-edge/webview2/>.

## Node.js

The Windows installer may bundle an unmodified `node.exe` copied from the
machine used to build the application. Node.js is distributed under the
Node.js license; see <https://nodejs.org/en/about/previous-releases>.
