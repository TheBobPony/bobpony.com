// Shared emulator code for every OS page.
// Each page defines window.OS_CONFIG = { name, image, memoryMB, acpi } before loading this file.
// `image` is a file name inside IMAGE_BASE; disk images are only ever loaded from there.

(function()
{
    const IMAGE_BASE = "https://dl.bobpony.com/.86imgs/";
    const V86_BASE = new URL("v86/", document.currentScript ? document.currentScript.src : location.href).href;
    const cfg = window.OS_CONFIG;
    const CHUNK_SIZE = 1024 * 1024; // the disk is fetched in 1 MB pieces, each only once
    let emulator = null;

    function $(id) { return document.getElementById(id); }

    // ---- Status messages: shown with the browser's own alert() ----
    // The "Show status messages" switch turns them off or on (remembered in this browser).

    const SUPPRESS_KEY = "v86_suppress_status";
    let suppressed = false;
    try { suppressed = localStorage.getItem(SUPPRESS_KEY) === "1"; } catch(e) {}

    $("chk_messages").checked = !suppressed;
    $("chk_messages").onchange = function()
    {
        suppressed = !this.checked;
        try
        {
            if(suppressed) localStorage.setItem(SUPPRESS_KEY, "1");
            else localStorage.removeItem(SUPPRESS_KEY);
        }
        catch(e) {}
    };

    function setStatus(text)
    {
        if(suppressed) return;
        // alert() blocks the page until OK is pressed; run it after the current event so the
        // code that triggered the message (e.g. an emulator event) finishes first.
        setTimeout(() => alert(text), 0);
    }

    // Toolbar buttons and switches (class "vm_control") stay disabled until the machine is running.
    function setControlsEnabled(on)
    {
        document.querySelectorAll(".vm_control").forEach(el => { el.disabled = !on; });
    }

    // Browsers may restore a ticked switch on reload; start every page with both switches off.
    $("chk_scale").checked = false;
    $("chk_details").checked = false;

    // The overlay over the screen: play button + caption, then spinner + loading text.
    function setOverlayText(text)
    {
        const overlay = $("play_overlay");
        if(overlay) overlay.querySelector("p").textContent = text;
    }

    function removeOverlay()
    {
        const overlay = $("play_overlay");
        if(overlay) overlay.remove();
    }

    // Loading failed: keep the overlay, swap the spinner for an error icon and show the message there.
    function fail(text)
    {
        const overlay = $("play_overlay");
        if(!overlay)
        {
            setStatus(text);
            return;
        }
        overlay.classList.add("error");
        const button = overlay.querySelector("button");
        button.disabled = true;
        button.setAttribute("aria-label", "Error");
        button.querySelector("i").className = "fa-solid fa-triangle-exclamation";
        const p = overlay.querySelector("p");
        p.textContent = text;
        p.setAttribute("role", "alert");
    }

    // Set a button's Font Awesome icon and label together.
    function setButton(button, icon, label)
    {
        const i = document.createElement("i");
        i.className = "fa-solid " + icon;
        i.setAttribute("aria-hidden", "true");
        button.replaceChildren(i, " " + label);
    }

    function formatSize(n)
    {
        const units = ["B", "KB", "MB", "GB", "TB"];
        let i = 0;
        while(n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
        return (i ? n.toFixed(1) : n) + " " + units[i];
    }

    function formatTime(t)
    {
        const pad = n => String(n).padStart(2, "0");
        if(t < 60) return t + "s";
        if(t < 3600) return (t / 60 | 0) + "m " + pad(t % 60) + "s";
        return (t / 3600 | 0) + "h " + pad((t / 60 | 0) % 60) + "m " + pad(t % 60) + "s";
    }

    // Build the image URL and refuse anything outside IMAGE_BASE (e.g. "../", other hosts, queries).
    function imageUrl(name)
    {
        // Plain file names only: letters, digits, dot, dash, underscore; no "..".
        if(!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name) || name.includes("..")) return null;
        const url = new URL(name, IMAGE_BASE);
        if(!url.href.startsWith(IMAGE_BASE) || url.search || url.hash || url.href === IMAGE_BASE)
        {
            return null;
        }
        return url.href;
    }

    const IMAGE_URL = imageUrl(cfg.image);

    // ---- Phones and tablets: warn about memory limits on the start screen ----
    // Mobile browsers (Safari on iPhone/iPad especially) give a page far less memory than a desktop,
    // and reload or close the tab when it uses too much.

    function mobileDevice()
    {
        const ua = navigator.userAgent;
        if(/Android/.test(ua)) return "Android device";
        if(/iPhone|iPod/.test(ua)) return "iPhone";
        // iPads ask for desktop sites, so they look like a Mac, except that they have a touch screen.
        if(/iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "iPad";
        if(navigator.userAgentData && navigator.userAgentData.mobile) return "mobile device";
        return null;
    }

    (function()
    {
        const device = mobileDevice();
        const overlay = $("play_overlay");
        if(!device || !overlay) return;

        const isApple = device === "iPhone" || device === "iPad";
        const note = document.createElement("p");
        note.className = "overlay_note";
        note.setAttribute("role", "note");
        const icon = document.createElement("i");
        icon.className = "fa-solid fa-circle-info";
        icon.setAttribute("aria-hidden", "true");
        note.append(icon, " Running on " + (/^[AEIOUi]/.test(device) ? "an " : "a ") +
            device + ": " + (isApple ? "Safari limits" : "mobile browsers limit") +
            " how much memory a page can use. " + cfg.name + " needs " + cfg.memoryMB +
            " MB of RAM, so it may run slowly, fail to start, or the page may reload on its own. " +
            "Closing other tabs and apps can help.");
        overlay.append(note);
    })();

    // Nothing loads until the play button over the screen is pressed.
    $("btn_play").onclick = function()
    {
        // Swap the play icon for a spinning loader while the image loads.
        this.disabled = true;
        this.setAttribute("aria-label", "Loading");
        this.querySelector("i").className = "fa-solid fa-circle-notch fa-spin";
        load();
    };

    function load()
    {
        setOverlayText("Loading disk image...");

        if(!IMAGE_URL)
        {
            fail("Disk images can only be loaded from " + IMAGE_BASE + ".");
        }
        else
        {
            // Is the image on the server? Ask for its first byte; the reply also gives its size.
            fetch(IMAGE_URL, { headers: { Range: "bytes=0-0" } }).then(function(r)
            {
                if(r.status === 206)
                {
                    const match = (r.headers.get("Content-Range") || "").match(/\/(\d+)$/);
                    if(match)
                    {
                        start(+match[1]);
                    }
                    else
                    {
                        fail("Can't read the size of " + IMAGE_URL +
                            ". The server must expose the Content-Range header (CORS).");
                    }
                }
                else if(r.ok)
                {
                    fail("The image server does not support range requests.");
                }
                else
                {
                    fail("No disk image found at " + IMAGE_URL + " (HTTP " + r.status + ").");
                }
            }).catch(function()
            {
                fail("Could not reach " + IMAGE_URL + ". The server may be down or not allow this site (CORS).");
            });
        }
    }

    function start(imageSize)
    {
        setOverlayText("Starting " + cfg.name + "...");

        emulator = new V86({
            wasm_path: V86_BASE + "v86.wasm",
            bios: { url: V86_BASE + "seabios.bin" },
            vga_bios: { url: V86_BASE + "vgabios.bin" },
            memory_size: cfg.memoryMB * 1024 * 1024,
            vga_memory_size: 16 * 1024 * 1024,
            acpi: cfg.acpi,
            // Stream the disk as the guest reads it, so multi-gigabyte images work.
            hda: { url: IMAGE_URL, async: true, size: imageSize, fixed_chunk_size: CHUNK_SIZE },
            screen_container: $("screen_container"),
            autostart: true,
        });

        // "emulator-started" also fires when Resume is pressed; only the first start shows a message.
        let started = false;
        emulator.add_listener("emulator-started", function()
        {
            if(started) return;
            started = true;
            removeOverlay();
            setControlsEnabled(true);
            refit();
            setStatus(cfg.name + " is running. Click the screen to capture the mouse (press Esc to release it).");
        });

        // Rescale whenever the guest changes resolution or switches text/graphics mode.
        emulator.add_listener("screen-set-size", () => setTimeout(refit, 0));

        attachStats(imageSize);
    }

    // ---- Technical details (same numbers v86's own UI shows) ----

    function attachStats(imageSize)
    {
        $("info_memory").textContent = cfg.memoryMB + " MB";
        $("info_vga_mem").textContent = "16 MB";
        $("info_ide_image").textContent = IMAGE_URL;
        $("info_ide_size").textContent = imageSize ? formatSize(imageSize) : "-";

        let lastTick = 0, runningTime = 0, lastCounter = 0, total = 0, timer = null;

        function update()
        {
            const now = Date.now();
            const counter = emulator.get_instruction_counter();
            if(counter < lastCounter) lastCounter -= 0x100000000; // 32-bit wrap-around
            const ips = counter - lastCounter;
            lastCounter = counter;
            total += ips;

            const dt = now - lastTick;
            if(dt)
            {
                runningTime += dt;
                lastTick = now;
                $("info_speed").textContent = (ips / 1000 / dt).toFixed(1);
                $("info_avg_speed").textContent = (total / 1000 / runningTime).toFixed(1);
                $("info_uptime").textContent = formatTime(runningTime / 1000 | 0);
            }
        }

        emulator.add_listener("emulator-started", function()
        {
            lastTick = Date.now();
            if(timer === null) timer = setInterval(update, 1000);
        });

        emulator.add_listener("emulator-stopped", function()
        {
            update();
            clearInterval(timer);
            timer = null;
        });

        // v86 reports the IDE channel: 0 = hard drive (primary), 1 = CD-ROM (secondary).
        const ide = { read: 0, readSectors: 0, write: 0, writeSectors: 0 };

        emulator.add_listener("ide-read-start", function()
        {
            $("info_ide_status").textContent = "Loading...";
        });

        emulator.add_listener("ide-read-end", function(args)
        {
            $("info_ide_status").textContent = "Idle";
            if(args[0] === 1)
            {
                cdStats.read += args[1];
                cdStats.readSectors += args[2];
                showCdStats();
                return;
            }
            ide.read += args[1];
            ide.readSectors += args[2];
            $("info_ide_bytes_read").textContent = formatSize(ide.read);
            $("info_ide_sectors_read").textContent = ide.readSectors.toLocaleString();
        });

        emulator.add_listener("ide-write-end", function(args)
        {
            if(args[0] !== 0) return;
            ide.write += args[1];
            ide.writeSectors += args[2];
            $("info_ide_bytes_written").textContent = formatSize(ide.write);
            $("info_ide_sectors_written").textContent = ide.writeSectors.toLocaleString();
        });

        emulator.add_listener("screen-set-size", function(args)
        {
            const [w, h, bpp] = args;
            $("info_vga_res").textContent = w + "x" + h + (bpp ? "x" + bpp : "");
            $("info_vga_mode").textContent = bpp ? "Graphical" : "Text";
        });

        emulator.add_listener("mouse-enable", function(on)
        {
            $("info_mouse").textContent = on ? "Yes" : "No";
        });
    }

    // ---- CD-ROM and floppy details (shown only while an image is inserted) ----

    const cdStats = { read: 0, readSectors: 0 };

    function showCdStats()
    {
        $("info_cd_bytes_read").textContent = formatSize(cdStats.read);
        $("info_cd_sectors_read").textContent = cdStats.readSectors.toLocaleString();
    }

    function showCdrom(file)
    {
        $("info_cdrom").classList.toggle("hidden", !file);
        if(!file) return;
        cdStats.read = cdStats.readSectors = 0;
        showCdStats();
        $("info_cd_image").textContent = file.name;
        $("info_cd_size").textContent = formatSize(file.size);
    }

    // Common floppy formats by image size.
    const FLOPPY_FORMATS = {
        163840: "160 KB 5.25\"", 184320: "180 KB 5.25\"", 327680: "320 KB 5.25\"",
        368640: "360 KB 5.25\"", 737280: "720 KB 3.5\"", 1228800: "1.2 MB 5.25\"",
        1474560: "1.44 MB 3.5\"", 1720320: "1.68 MB 3.5\" (DMF)", 1763328: "1.72 MB 3.5\"",
        2949120: "2.88 MB 3.5\"",
    };

    function showFloppy(file)
    {
        $("info_floppy").classList.toggle("hidden", !file);
        if(!file) return;
        $("info_fd_image").textContent = file.name;
        $("info_fd_size").textContent = formatSize(file.size);
        $("info_fd_format").textContent = FLOPPY_FORMATS[file.size] || "Non-standard size";
    }

    // ---- Buttons ----

    $("chk_details").onchange = function()
    {
        $("details_panel").classList.toggle("hidden", !this.checked);
        // On wide screens the details take a column beside the screen, so refit it.
        refit();
    };

    $("btn_ctrlaltdel").onclick = function()
    {
        if(emulator) emulator.keyboard_send_scancodes([0x1D, 0x38, 0x53, 0x9D, 0xB8, 0xD3]);
    };

    // Fullscreen: only the emulator screen goes fullscreen, and it is scaled up to fill the display
    // (keeping its aspect ratio) whether or not "Scale screen to fit" is on. Esc leaves fullscreen.
    // Safari on iPhone can't make a page element fullscreen, so there (or whenever the browser
    // refuses) the page fakes it: the screen fills the window, the VM buttons stay at the top,
    // and an "Exit full screen" button leaves it.
    $("btn_fullscreen").onclick = function()
    {
        if(!emulator) return;
        const container = $("screen_container");
        const request = container.requestFullscreen || container.webkitRequestFullscreen;
        const enabled = document.fullscreenEnabled || document.webkitFullscreenEnabled;
        if(!request || !enabled)
        {
            setPageFullscreen(true);
            return;
        }
        Promise.resolve(request.call(container)).then(function()
        {
            // Lets keys such as Esc and Alt+Tab reach the guest where the browser supports it.
            if(navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {});
        }).catch(() => setPageFullscreen(true));
    };

    function setPageFullscreen(on)
    {
        document.body.classList.toggle("page_fullscreen", on);
        document.documentElement.classList.toggle("page_fullscreen", on);
        if(on) window.scrollTo(0, 0);
        setTimeout(refit, 0);
    }

    $("btn_exit_fullscreen").onclick = () => setPageFullscreen(false);

    // Some browsers refuse without rejecting the request (e.g. the older webkit-prefixed call):
    // they fire an error event instead. Fall back to the in-page version then too.
    document.addEventListener("fullscreenerror", () => { if(emulator) setPageFullscreen(true); });
    document.addEventListener("webkitfullscreenerror", () => { if(emulator) setPageFullscreen(true); });

    function isFullscreen()
    {
        return (document.fullscreenElement || document.webkitFullscreenElement) === $("screen_container") ||
            document.body.classList.contains("page_fullscreen");
    }

    document.addEventListener("fullscreenchange", () => setTimeout(refit, 0));
    document.addEventListener("webkitfullscreenchange", () => setTimeout(refit, 0));

    // Clicking the running screen captures the mouse (v86 sends its movement to the guest).
    $("screen_container").addEventListener("click", function()
    {
        if(emulator && emulator.is_running() && !document.pointerLockElement)
        {
            emulator.lock_mouse().catch(() => {});
        }
    });

    $("btn_pause").onclick = function()
    {
        if(!emulator) return;
        if(emulator.is_running())
        {
            emulator.stop();
            setButton(this, "fa-play", "Resume");
        }
        else
        {
            emulator.run();
            setButton(this, "fa-pause", "Pause");
        }
    };

    // Reset: reload the page with fresh copies of its files, so the machine starts over from the
    // original disk image (v86 keeps disk writes in memory only, so a reload discards them).
    // Asks first, since everything since the machine started is lost.
    $("btn_reset").onclick = async function()
    {
        if(!confirm("Reset " + cfg.name + "?\n\nThe page will reload and " + cfg.name +
            " will start fresh from the original disk image. All changes since it started will be lost."))
        {
            return;
        }

        setControlsEnabled(false);
        if(emulator) emulator.stop();

        // Clear this page's cache: fetch each of the page's own files again, bypassing the browser
        // cache (this replaces the cached copies), and empty any Cache Storage the site has.
        const own = [location.href]
            .concat([...document.querySelectorAll("script[src], link[rel=stylesheet]")].map(el => el.src || el.href))
            .concat(["v86.wasm", "seabios.bin", "vgabios.bin"].map(f => V86_BASE + f))
            .filter(url => new URL(url).origin === location.origin);
        await Promise.all(own.map(url => fetch(url, { cache: "reload" }).catch(() => {})));
        if(window.caches)
        {
            try { await Promise.all((await caches.keys()).map(key => caches.delete(key))); } catch(e) {}
        }

        location.reload();
    };

    // ---- CD/DVD and floppy: the button picks a file, or ejects the one inserted ----

    function mediaButton(buttonId, inputId, label, icon, insert, eject, showDetails)
    {
        const button = $(buttonId), input = $(inputId);
        let inserted = false;

        button.onclick = function()
        {
            if(!emulator) return;
            if(inserted)
            {
                eject();
                inserted = false;
                showDetails(null);
                setButton(button, icon, "Insert " + label);
                setStatus(label + " ejected.");
            }
            else
            {
                input.click();
            }
        };

        input.onchange = async function()
        {
            const file = input.files[0];
            input.value = "";
            if(!file || !emulator) return;
            try
            {
                await insert({ buffer: file });
                inserted = true;
                showDetails(file);
                setButton(button, "fa-eject", "Eject " + label);
                setStatus(file.name + " inserted (" + formatSize(file.size) + ").");
            }
            catch(e)
            {
                setStatus("Could not insert " + file.name + ": " + e.message);
            }
        };
    }

    mediaButton("btn_cdrom", "file_cdrom", "CD/DVD", "fa-compact-disc",
        f => emulator.set_cdrom(f), () => emulator.eject_cdrom(), showCdrom);
    mediaButton("btn_floppy", "file_floppy", "floppy", "fa-floppy-disk",
        f => emulator.set_fda(f), () => emulator.eject_fda(), showFloppy);

    // ---- On-screen keyboard (button shown on narrow screens and touch devices) ----
    // Focusing a hidden text box opens the phone's keyboard; v86 types what is entered into the guest
    // (it accepts keys from text boxes with the "phone_keyboard" class).

    const phoneKeyboard = $("phone_keyboard");

    // Opens the keyboard; it closes the usual way (the phone's own Done/close key).
    $("btn_keyboard").onclick = function()
    {
        if(!emulator) return;
        phoneKeyboard.value = "";
        phoneKeyboard.focus({ preventScroll: true });
    };

    // ---- Scale screen to fit the page width and window height ----

    function updateScale()
    {
        if(!emulator) return;
        const container = $("screen_container");
        const full = isFullscreen();
        const on = $("chk_scale").checked || full;
        $("screen_container").classList.toggle("scaled", on);
        emulator.screen_set_scale(1, 1);
        container.querySelectorAll(":scope > div, :scope > canvas").forEach(el => { el.style.margin = ""; });
        if(!on)
        {
            keepNativeSize(container);
            return;
        }

        // Measure whichever is showing: the canvas (graphics mode) or the text layer (text mode).
        const canvas = container.querySelector("canvas");
        const shown = canvas.style.display !== "none" ? canvas : container.querySelector("div");
        const rect = shown.getBoundingClientRect();
        if(!rect.width || !rect.height) return;

        // Fullscreen: fill the display. Otherwise: fit the page width and the window height.
        const maxWidth = full ? container.clientWidth : container.closest(".stage_main").clientWidth;
        const maxHeight = full ? container.clientHeight : window.innerHeight - 20;
        const n = Math.min(maxWidth / rect.width, maxHeight / rect.height);
        emulator.screen_set_scale(n, n);

        // Fullscreen: center the scaled screen on the display.
        if(full)
        {
            const left = Math.max(0, (maxWidth - rect.width * n) / 2);
            const top = Math.max(0, (maxHeight - rect.height * n) / 2);
            shown.style.margin = top + "px 0 0 " + left + "px";
        }
    }

    // v86 shows small graphics screens (640 wide or less, e.g. the Windows XP boot screen) at double
    // size when the window has room. Pages with noAutoZoom in OS_CONFIG show them at their real size.
    function keepNativeSize(container)
    {
        if(!cfg.noAutoZoom) return;
        const canvas = container.querySelector("canvas");
        if(canvas.style.display === "none" || !canvas.width) return;
        const shownWidth = canvas.getBoundingClientRect().width;
        const k = canvas.width / shownWidth;
        if(shownWidth && k < 0.99) emulator.screen_set_scale(k, k);
    }

    // ---- Keep the screen and the technical details from overlapping ----
    // On wide pages the details sit in a column right of the screen. If the guest's screen is too
    // wide for the space left beside that column, move the details below the screen instead.
    // (With "Scale screen to fit" on, the screen shrinks to fit beside the column, so no need.)

    function updateLayout()
    {
        const stage = document.querySelector(".stage");
        stage.classList.remove("stacked");
        if($("chk_scale").checked || $("details_panel").classList.contains("hidden")) return;

        const available = stage.querySelector(".stage_main").clientWidth;
        const screenWidth = document.querySelector(".screen_wrap").getBoundingClientRect().width;
        stage.classList.toggle("stacked", screenWidth > available + 1);
    }

    // Order matters: the side-by-side check must measure the screen at its real (unscaled) size,
    // and "Scale screen to fit" must measure the column the screen ends up in.
    function refit()
    {
        updateScale();   // unscaled when the switch is off
        updateLayout();  // side by side, or details below a too-wide screen
        if($("chk_scale").checked || isFullscreen()) updateScale(); // fit the final column
    }

    $("chk_scale").onchange = refit;
    window.addEventListener("resize", refit);
})();
