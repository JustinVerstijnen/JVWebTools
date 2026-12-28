# IntunePackageTool

IntunePackageTool is a lightweight, web-based tool created by Justin Verstijnen. It converts a single Windows installer or script into a `.intunewin` package for Microsoft Intune directly in your browser.

## Main features

- Drag and drop a file or click the upload area to browse your device.
- Package a single file up to 256 MiB. Common examples include
  - Windows installers (`.exe` and `.msi`)
  - PowerShell scripts (`.ps1`)
  - Batch scripts (`.bat` and `.cmd`)
- Start packaging automatically as soon as you select a file; the upload area collapses into a compact row, with Clear and Download still available.
- Process the file locally without installing any software or running a command.
- Download the package using the original file name with the `.intunewin` extension. For example, `Setup.exe` becomes `Setup.intunewin`.
- Select **Clear** to cancel processing or discard the current package and start again.

**Keep your package private.** The package contains both the encrypted file and the keys needed to decrypt it. Treat it with the same care as the original installer or script.

### What the tool doesn't do

- Upload your source file to a packaging server or run it on your device.
- Package folders, multiple files or additional dependencies.
- Extract MSI properties such as the product code or product version. Automatic path inspection is currently limited to supported Inno Setup EXEs.
- Configure the Intune app automatically. EXE suggestions are separate from the package.
- Upload the package to Microsoft Intune or deploy it to devices.

For applications that require multiple files or automatic MSI metadata extraction, use the [Microsoft Win32 Content Prep Tool](https://github.com/microsoft/Microsoft-Win32-Content-Prep-Tool).

## EXE deployment settings

After packaging an EXE, review the **Intune settings** panel. It checks for Inno Setup, NSIS and WiX Burn signatures without running the file. The suggested switches are starting points. For unknown installers, enter the vendor's silent arguments. Copy verified commands into **Program** in Intune.

For supported Unicode Inno Setup 6.0–6.2 installers, the tool checks the compressed header locally (LZMA1 and CRC validation) and shows the installer name, version, default directory and candidate executable. The folder and file rule are prefilled only when the metadata can be interpreted. For Program Files paths, the suggested command adds `/ALLUSERS` and an explicit `/DIR` for 64-bit Windows in System context. This is a recommended target, not a guarantee of how every installer behaves. The installed file version is not inferred from the installer version. A bootstrapper, custom setup script, unsupported compression/layout or a user-specific directory may require manual verification. The tool does not run the installer. Existing installs and installer scripts may affect the final path.

For unknown EXE installers, the tool additionally scans printable ASCII and UTF-16LE strings for plausible command-line switches. It inspects the full executable up to 32 MiB; for larger files it samples the first and last 16 MiB. Matches are **unverified candidates**, including any known-looking flags or options in help-like text. Binary compression, dynamic argument parsing and nested installers can prevent reliable extraction, and false positives are possible. No candidates are automatically added to the install command.

When no known installer engine is recognized, the tool also gives a copyable PowerShell command (`& '.\Setup.exe' /?`) and a box to paste the resulting help text. Run only a trusted EXE in an isolated Windows test VM: a help switch is not guaranteed to be supported and may start installation. The page never runs the executable.

For an unconfirmed file detection rule, use the installed program on a test PC. Alternatively, expand the lookup, review the PowerShell snippet and run it on a Windows test PC with the app installed. Select the app and paste the resulting JSON into the tool. Verify the app, scope, command and registry key. A registry value check confirms presence only. A bootstrapper may install multiple products, and uninstall commands can vary by version. Review the JSON for private paths before pasting it into a page with external scripts.

See [Microsoft's Win32 app instructions](https://learn.microsoft.com/en-us/intune/app-management/deployment/add-win32), [Inno Setup switches](https://jrsoftware.org/ishelp/topic_setupcmdline.htm) and [NSIS switches](https://nsis.sourceforge.io/Docs/Chapter3.html).

## Hosting

You can host IntunePackageTool on any static website that supports HTTPS, including Azure Static Web Apps. Publish `index.html` and the `assets` folder together. No build step or backend is required.

To run the tool locally, open `index.html` in a recent version of Microsoft Edge or Google Chrome. If you have the standalone `IntunePackageTool.html` file, you can open it directly.

The page uses Umami Cloud for analytics and Google AdSense for advertising. These services make external network requests. The packaging code does not send them file names or file contents. If you host your own copy, replace or remove the tracking and advertising IDs in the HTML.

## Technical Architecture

- **Languages** — HTML, CSS and JavaScript
- **Platform** — Static web hosting or a local HTML file
- **Runtime model** — Client-side processing in a Web Worker
- **Architecture** — In-memory packaging with no server-side storage
- **Package format** — ZIP archives and `Detection.xml` metadata using `ProfileVersion1`
- **Cryptography** — AES-256-CBC, HMAC-SHA256 and SHA-256 through the Web Crypto API
- **Dependencies** — Built-in browser APIs for packaging

## Changelog/new features

### Version 1.3.0 (local customised build)

- Adds static switch discovery for unknown PE executables in the existing local worker.
- Shows candidate strings and their evidence without claiming they are supported or applying them automatically.
- Adds a copyable PowerShell help command and optional help-output parser; no EXE execution from the browser.
- Keeps the existing Intune layout and detection logic unchanged.
- Tested with the supplied Adobe download manager (no plausible static candidates) and Greenshot (existing Inno Setup analysis retained), plus constructed PE-format test data with ASCII, UTF-16LE and help-output candidates, and large-file sampling. The Windows help commands and actual Intune deployment have not been executed.

### Version 1.2.1 (local customised build)

- Collapses the file selection area after selecting a valid file.
- Orders the Intune settings as installer type, **2. Application** (install and uninstall), **4. Detection rule** and installer metadata.
- Suggests a silent Inno Setup uninstall command when the installer metadata identifies an uninstall directory under `{app}`. The suggestion assumes a standard C: drive and `unins000.exe`; verify the installed uninstaller, since the numeric suffix or path may differ. The test-PC registry lookup remains available to override this suggestion. The original setup EXE does not have a general Inno Setup `/UNINSTALL` switch.

### Version 1.2.0 (local customised build)

- Added bounded, local Inno Setup metadata extraction in the packaging worker.
- Added editable file detection suggestions and matching machine-wide installation arguments for supported Program Files paths.
- Left unsupported installers and uncertain metadata on the existing manual/test-PC lookup path. No new network dependencies.
- Validation for this build: the supplied Greenshot 1.3.328 EXE (Inno Setup 6.1.0) produced its expected metadata and suggested file rule; the supplied Adobe Download Manager produced no automatic rule. The package was decrypted and its contents compared byte-for-byte. The JavaScript and simulated UI were tested locally; a Windows installation and Intune deployment were not tested. Other Inno layouts are not guaranteed.

### Version 1.1.0

- Added local EXE recognition, editable deployment commands and a test PC lookup for registry detection.

### Version 1.0.0

- Initial release with drag-and-drop file selection, local packaging and direct download.

## Issues

You can report bugs or request features through [GitHub Issues](https://github.com/JustinVerstijnen/IntunePackageTool/issues). Include your browser version, file type, approximate file size and any error message. Please keep private installers and packages out of public issues.

The package structure and file integrity have been tested locally. Upload and deployment in Microsoft Intune have yet to be verified. Test your package on a pilot device before deploying it more widely.

## License

This project is licensed under the **MIT license**. You can use, modify and host the tool yourself under the terms of the license. Use it at your own risk. No guarantees or official support are provided.
