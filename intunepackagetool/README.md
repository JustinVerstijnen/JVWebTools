# IntunePackageTool

IntunePackageTool is a lightweight, web-based tool created by Justin Verstijnen. It converts a single Windows installer or script into a `.intunewin` package for Microsoft Intune directly in your browser.

## Main features

- Drag and drop a file or click the upload area to browse your device.
- Package a single file up to 256 MiB. Common examples include
  - Windows installers (`.exe` and `.msi`)
  - PowerShell scripts (`.ps1`)
  - Batch scripts (`.bat` and `.cmd`)
- Start packaging automatically as soon as you select a file.
- Process the file locally without installing any software or running a command.
- Download the package using the original file name with the `.intunewin` extension. For example, `Setup.exe` becomes `Setup.intunewin`.
- Select **Clear** to cancel processing or discard the current package and start again.

**Keep your package private.** The package contains both the encrypted file and the keys needed to decrypt it. Treat it with the same care as the original installer or script.

### What the tool doesn't do

- Upload your source file to a packaging server or run it on your device.
- Package folders, multiple files or additional dependencies.
- Extract MSI properties such as the product code or product version.
- Generate installation commands, uninstall commands or detection rules.
- Upload the package to Microsoft Intune or deploy it to devices.

For applications that require multiple files or automatic MSI metadata extraction, use the [Microsoft Win32 Content Prep Tool](https://github.com/microsoft/Microsoft-Win32-Content-Prep-Tool).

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

### Version 1.0.0

- Initial release with drag-and-drop file selection, local packaging and direct download.

## Issues

You can report bugs or request features through [GitHub Issues](https://github.com/JustinVerstijnen/IntunePackageTool/issues). Include your browser version, file type, approximate file size and any error message. Please keep private installers and packages out of public issues.

The package structure and file integrity have been tested locally. Upload and deployment in Microsoft Intune have yet to be verified. Test your package on a pilot device before deploying it more widely.

## License

This project is licensed under the **MIT license**. You can use, modify and host the tool yourself under the terms of the license. Use it at your own risk. No guarantees or official support are provided.
