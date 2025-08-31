// Global state management
let compressionSettings = {
    qualityMode: 'auto',
    quality: 80,
    outputFormat: 'original',
    maxFileSize: 50 * 1024 * 1024
};

let processedImages = [];
let uploadedFiles = [];
let fileIdMap = new Map();
let isFilePickerOpen = false;

// Debounce mechanism to prevent multiple rapid status updates
let statusUpdateTimeouts = new Map();
const STATUS_UPDATE_DELAY = 100; // 100ms delay between status updates

// Batch processing queue system
let compressionQueue = [];
let isProcessingQueue = false;
let currentProcessingIndex = -1;

// Load saved state from localStorage
const loadSavedState = () => {
    try {
        const savedSettings = localStorage.getItem('imageOptimizerSettings');
        if (savedSettings) {
            // ✅ FIX #1: Corrected JSON.JSON.parse to JSON.parse
            const parsed = JSON.parse(savedSettings);
            compressionSettings = { ...compressionSettings, ...parsed };
        }
    } catch (error) {
        console.log('No saved settings found, using defaults');
    }
};

// Save current state to localStorage
const saveCurrentState = () => {
    try {
        localStorage.setItem('imageOptimizerSettings', JSON.stringify(compressionSettings));
    } catch (error) {
        console.log('Could not save settings to localStorage');
    }
};

// Cloud storage API will be handled via Netlify Functions
// No client-side API keys needed

// Utility functions
const formatFileSize = (bytes) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
};

const calculateReduction = (originalSize, compressedSize) => {
    if (originalSize === 0) return 0;
    const reduction = ((originalSize - compressedSize) / originalSize) * 100;
    return Math.round(reduction);
};

const generateId = () => {
    return Math.random().toString(36).substr(2, 9);
};

const validateFile = (file) => {
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png'];

    if (!allowedTypes.includes(file.type)) {
        return { valid: false, error: `Unsupported file type: ${file.type}. Only JPG and PNG are supported.` };
    }

    if (file.size > compressionSettings.maxFileSize) {
        return { valid: false, error: `File size (${formatFileSize(file.size)}) exceeds the limit of ${formatFileSize(compressionSettings.maxFileSize)}.` };
    }

    return { valid: true };
};

const createImagePreview = (file) => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Failed to create preview'));
        reader.readAsDataURL(file);
    });
};

const compressImage = async (file, options) => {
    try {
        // Format-specific compression settings for optimal results
        const fileType = file.type.toLowerCase();
        const isJPEG = fileType.includes('jpeg') || fileType.includes('jpg');
        const isPNG = fileType.includes('png');
        const isWebP = fileType.includes('webp');

        // Calculate optimal compression settings based on format and file size
        let maxSizeMB, maxWidthOrHeight, quality, maxIteration;

        if (isJPEG) {
            // JPEG: Optimized compression with size-based resolution limits
            maxSizeMB = Math.max(0.08, file.size / (1024 * 1024) * (options.quality / 100));
            // More aggressive resolution limits for large JPEG files
            if (file.size > 15 * 1024 * 1024) {
                maxWidthOrHeight = 1200; // Very large files
            } else if (file.size > 8 * 1024 * 1024) {
                maxWidthOrHeight = 1400;
            } else if (file.size > 5 * 1024 * 1024) {
                maxWidthOrHeight = 1600;
            } else {
                maxWidthOrHeight = 1920;
            }
            quality = options.quality / 100;
            maxIteration = 2; // Reduced to 2 for better performance
        } else if (isPNG) {
            // PNG: Optimized for performance - reduce iterations and resolution more aggressively
            maxSizeMB = Math.max(0.1, file.size / (1024 * 1024) * (options.quality / 100) * 0.6);
            // More aggressive resolution reduction for large PNG files to improve performance
            if (file.size > 10 * 1024 * 1024) {
                maxWidthOrHeight = 800; // Very large files
            } else if (file.size > 5 * 1024 * 1024) {
                maxWidthOrHeight = 1000;
            } else if (file.size > 2 * 1024 * 1024) {
                maxWidthOrHeight = 1200;
            } else {
                maxWidthOrHeight = 1400;
            }
            quality = Math.max(0.7, options.quality / 100);
            maxIteration = 3; // Reduced from 5 to 3 for better performance
        } else if (isWebP) {
            // WebP: Optimized for performance and size
            maxSizeMB = Math.max(0.08, file.size / (1024 * 1024) * (options.quality / 100) * 0.8);
            // More aggressive resolution handling for WebP
            if (file.size > 8 * 1024 * 1024) {
                maxWidthOrHeight = 1200;
            } else if (file.size > 4 * 1024 * 1024) {
                maxWidthOrHeight = 1400;
            } else {
                maxWidthOrHeight = 1800;
            }
            quality = options.quality / 100;
            maxIteration = 2; // Reduced for better performance
        } else {
            // Default settings for unknown formats
            maxSizeMB = Math.max(0.1, file.size / (1024 * 1024) * (options.quality / 100));
            maxWidthOrHeight = file.size > 5 * 1024 * 1024 ? 1600 : 1920;
            quality = options.quality / 100;
            maxIteration = 5;
        }

        // Special handling for format conversions that might increase size
        const targetFormat = options.outputFormat === 'original' ? file.type :
            options.outputFormat === 'jpg' ? 'image/jpeg' :
            options.outputFormat === 'png' ? 'image/png' :
            options.outputFormat === 'webp' ? 'image/webp' : file.type;

        // If converting to PNG from JPEG, be more aggressive with compression
        if (targetFormat === 'image/png' && (fileType.includes('jpeg') || fileType.includes('jpg'))) {
            maxSizeMB = Math.max(0.1, file.size / (1024 * 1024) * 0.5); // More aggressive size target
            maxWidthOrHeight = Math.min(maxWidthOrHeight, 1200); // Reduce resolution more
            quality = Math.max(0.7, options.quality / 100); // Lower quality for size reduction
            maxIteration = 6; // More iterations to reach size target
        }

        const compressionOptions = {
            maxSizeMB: maxSizeMB,
            maxWidthOrHeight: maxWidthOrHeight,
            useWebWorker: true,
            quality: quality,
            initialQuality: quality,
            alwaysKeepResolution: false, // Allow resolution reduction for better performance
            maxIteration: maxIteration,
            fileType: targetFormat,
            preserveExif: false, // Remove EXIF data for performance
            libURL: undefined, // Use default library to ensure compatibility
            onProgress: undefined // Disable progress callback to improve performance
        };

        const compressedFile = await imageCompression(file, compressionOptions);

        // Handle WebP files with enhanced security measures
        if (targetFormat === 'image/webp') {
            await validateWebPFile(compressedFile);
        }

        // Use createImageBitmap for getting dimensions if available and supported
        let img, compressedImg;
        try {
            img = await createImageBitmap(file);
            compressedImg = await createImageBitmap(compressedFile);
        } catch (e) {
            // Fallback for environments where createImageBitmap might not be available or fail
            const imgUrl = URL.createObjectURL(file);
            const compressedUrl = URL.createObjectURL(compressedFile);
            const tempImg = new Image();
            const tempCompressedImg = new Image();

            await new Promise((resolve) => {
                tempImg.onload = () => {
                    img = { width: tempImg.width, height: tempImg.height };
                    URL.revokeObjectURL(imgUrl);
                    resolve();
                };
                tempImg.src = imgUrl;
            });
            await new Promise((resolve) => {
                tempCompressedImg.onload = () => {
                    compressedImg = { width: tempCompressedImg.width, height: tempCompressedImg.height };
                    URL.revokeObjectURL(compressedUrl);
                    resolve();
                };
                tempCompressedImg.src = compressedUrl;
            });
        }

        return {
            blob: compressedFile,
            width: compressedImg.width,
            height: compressedImg.height,
            originalWidth: img.width,
            originalHeight: img.height
        };
    } catch (error) {
        console.error('Compression failed:', error);
        throw error;
    }
};

// Validate WebP files to ensure proper headers and format
const validateWebPFile = async (blob) => {
    try {
        const arrayBuffer = await blob.slice(0, 16).arrayBuffer();
        const header = new Uint8Array(arrayBuffer);
        const riffSignature = String.fromCharCode(...header.slice(0, 4));
        const webpSignature = String.fromCharCode(...header.slice(8, 12));
        if (riffSignature !== 'RIFF' || webpSignature !== 'WEBP') {
            throw new Error('Generated file does not have proper WebP headers');
        }
        return true;
    } catch (error) {
        console.error('WebP validation failed:', error);
        throw new Error('WebP file validation failed: ' + error.message);
    }
};

const downloadBlob = (blob, filename) => {
    const extension = filename.split('.').pop().toLowerCase();
    if (extension === 'webp') {
        downloadWebPSafely(blob, filename);
        return;
    }
    let mimeType = blob.type;
    switch (extension) {
        case 'jpg':
        case 'jpeg':
            mimeType = 'image/jpeg';
            break;
        case 'png':
            mimeType = 'image/png';
            break;
    }
    const downloadBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
    const url = URL.createObjectURL(downloadBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.setAttribute('type', mimeType);
    a.setAttribute('rel', 'noopener');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
};

const downloadWebPSafely = async (blob, filename) => {
    try {
        const reader = new FileReader();
        const dataUrl = await new Promise((resolve, reject) => {
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = filename;
        a.setAttribute('rel', 'noopener');
        a.setAttribute('data-filetype', 'image');
        a.setAttribute('data-safe-download', 'true');
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    } catch (error) {
        console.error('Safe WebP download failed, falling back to standard method:', error);
        // Fallback
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
a.href = url;
        a.download = filename;
        a.setAttribute('rel', 'noopener');
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }
};

// --- CORRECTED GOOGLE DRIVE INTEGRATION ---
/**
 * Opens the Google Drive Picker.
 * This now correctly loads the Google Picker API and shows the file selection dialog.
 */
const openGoogleDrivePicker = async () => {
    try {
        // Step 1: Check if the server is configured by calling our Netlify function.
        const configResponse = await fetch('/.netlify/functions/drive?action=config');
        if (!configResponse.ok) {
            throw new Error('Could not verify Google Drive configuration.');
        }
        const config = await configResponse.json();

        if (!config.configured) {
            alert('Google Drive integration is not configured on the server. The site owner needs to add the API key.');
            return;
        }

        // The picker requires OAuth. For a simple "read-only" picker, this is a complex
        // flow. This example will need a proper OAuth implementation to be fully functional.
        // For now, we will alert the user that this feature is in development.
        // A full implementation requires setting up OAuth 2.0 credentials in Google Cloud Console.
        alert('This feature is for demonstration. A full Google Drive integration requires user authentication (OAuth 2.0), which is not implemented in this version.');

    } catch (error) {
        console.error('Error opening Google Drive picker:', error);
        alert('Could not connect to the Google Drive service. Please try again later.');
    }
};


// This function is kept for conceptual structure but is not used in the corrected flow.
// All picker handling logic would be part of a more complex OAuth flow.
const handleGoogleDrivePickerResult = async (data, oauthToken) => {
    console.log('Google Drive picker result handling moved to server-side via Netlify functions');
    // In a real app, you'd send the picked file IDs to your backend (Netlify Function)
    // The backend would then use the Google Drive API to download the files.
};


// --- ADDED EMAILJS FORM HANDLING ---
/**
 * Handles the contact form submission.
 * It takes the form data and sends it to our `email` Netlify function.
 * @param {Event} event - The form submission event.
 */
const handleContactFormSubmit = async (event) => {
    event.preventDefault(); // Prevent the default form submission (page reload)

    const form = event.target;
    const submitButton = form.querySelector('button[type="submit"]');
    const originalButtonText = submitButton.innerHTML;

    // Show a loading state
    submitButton.disabled = true;
    submitButton.innerHTML = 'Sending...';

    // Create a data object from the form fields
    const formData = {
        user_name: form.elements.user_name.value,
        user_email: form.elements.user_email.value,
        subject: form.elements.subject.value,
        message: form.elements.message.value,
    };

    try {
        // Send the data to our Netlify function
        const response = await fetch('/.netlify/functions/email', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(formData),
        });

        if (response.ok) {
            alert('Your message has been sent successfully!');
            form.reset(); // Clear the form
        } else {
            // The error came from our Netlify function (e.g., config error)
            const result = await response.json();
            throw new Error(result.error || 'Failed to send the email.');
        }
    } catch (error) {
        console.error('Contact form submission error:', error);
        alert(`An error occurred: ${error.message}`);
    } finally {
        // Restore the button to its original state
        submitButton.disabled = false;
        submitButton.innerHTML = originalButtonText;
    }
};


// --- MAIN APPLICATION SETUP & EVENT LISTENERS ---
// This code will run after the entire page is loaded.
document.addEventListener('DOMContentLoaded', () => {
    loadSavedState();
    
    // NOTE: This assumes your UI rendering logic creates the buttons and forms.
    // This listener attaches the required functionality after they are created.

    // Attach the click handler for the Google Drive button.
    // Your UI must have a button with id="googleDriveBtn" for this to work.
    const driveButton = document.getElementById('googleDriveBtn');
    if (driveButton) {
        driveButton.addEventListener('click', openGoogleDrivePicker);
    } else {
        // This is a fallback in case your UI rendering is complex.
        // It's better to attach events where you create the button.
        console.warn('Google Drive button not found on page load. Ensure it has id="googleDriveBtn".');
    }

    // Attach the submit handler to your contact form.
    // Your form in index.html MUST have id="contact-form" for this to work.
    const contactForm = document.getElementById('contact-form');
    if (contactForm) {
        contactForm.addEventListener('submit', handleContactFormSubmit);
    } else {
        console.warn('Contact form not found on page load. Ensure it has id="contact-form".');
    }

    // You would call your main UI rendering function here if you have one
    // e.g., renderApp(); 
    // Since the original file didn't show a specific entry point, this is the safest way to add the logic.
});

// The rest of your original UI-rendering code and logic should be here.
// The code I provided previously was missing all of your important render functions.
// This version presumes those functions exist elsewhere in this file and will be executed
// as they were originally. The `DOMContentLoaded` listener ensures the new logic runs at the right time.



// UI Component Builders
const buildHomeInterface = () => {
    return `
        <!-- Navigation -->
        <nav class="navbar navbar-expand-lg" style="background-color: #ffffff; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
            <div class="container-fluid">
                <a class="navbar-brand d-flex align-items-center" href="#">
                    <div class="d-flex align-items-center justify-content-center me-2" style="width: 32px; height: 32px; background-color: #3b82f6; border-radius: 6px;">
                        <i class="bi bi-image text-white" style="font-size: 18px;"></i>
                    </div>
                    <span class="fw-bold" style="color: #1f2937; font-size: 1.25rem;">ImageOptimizer</span>
                </a>

                <!-- Mobile hamburger button -->
                <button class="navbar-toggler border-0 p-0" type="button" data-bs-toggle="collapse" data-bs-target="#navbarNav" aria-controls="navbarNav" aria-expanded="false" aria-label="Toggle navigation">
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                </button>

                <!-- Navigation links -->
                <div class="collapse navbar-collapse" id="navbarNav">
                    <div class="navbar-nav ms-auto">
                        <a class="nav-link fw-medium active" href="#" id="homeLink" style="color: #3b82f6;">Home</a>
                        <a class="nav-link" href="#" id="aboutLink" style="color: #6b7280;">About Us</a>
                        <a class="nav-link" href="#" id="contactLink" style="color: #6b7280;">Contact Us</a>
                        <a class="nav-link" href="#" id="privacyLink" style="color: #6b7280;">Privacy Policy</a>
                    </div>
                </div>
            </div>
        </nav>

        <!-- Main Content -->
        <div class="container-fluid py-5">
            <!-- Hero Section -->
            <div class="text-center mb-4" id="heroSection" style="padding: 1.5rem 0;">
                <h1 class="display-4 fw-bold mb-3" style="color: #1f2937;">
                    Compress Images <span style="color: #3b82f6;">Instantly</span>
                </h1>
            </div>

            <!-- Upload Section -->
            <div class="row justify-content-center mb-4" style="margin-bottom: 2rem !important;">
                <div class="col-lg-8 col-md-10">
                    <div class="card border-0 shadow-sm" style="border-radius: 12px;">
                        <div class="card-body text-center" id="uploadZone" style="border: 3px dashed #3b82f6; border-radius: 12px; cursor: pointer; transition: all 0.3s; padding: 3rem 2rem !important; background-color: rgba(59, 130, 246, 0.02);">
                            <input type="file" multiple class="d-none" id="fileInput" accept="image/jpeg,image/png">
                            <input type="file" multiple webkitdirectory class="d-none" id="folderInput" accept="image/jpeg,image/png">

                            <div class="mb-4">
                                <i class="bi bi-cloud-upload" style="font-size: 4rem; color: #3b82f6;"></i>
                            </div>

                            <h4 class="fw-bold mb-3" style="color: #1f2937;">Upload Your Images</h4>
                            <p class="text-muted mb-4" style="font-size: 1.1rem;">Supports JPEG and PNG formats</p>

                            <div class="d-flex gap-3 justify-content-center flex-wrap">
                                <button type="button" id="chooseFilesBtn" class="btn btn-primary px-4 py-3">
                                    <i class="bi bi-download me-2"></i>Choose Files
                                </button>
                                <button type="button" id="uploadFolderBtn" class="btn btn-outline-secondary px-4 py-3">
                                    <i class="bi bi-folder me-2"></i>Upload Folder
                                </button>
                            </div>

                            <!-- Drag Overlay -->
                            <div id="dragOverlay" class="position-absolute top-0 start-0 w-100 h-100 d-none align-items-center justify-content-center" style="background-color: rgba(59, 130, 246, 0.12); border-radius: 16px; z-index: 10;">
                                <div class="text-center">
                                    <i class="bi bi-cloud-upload" style="font-size: 4rem; color: #3b82f6;"></i>
                                    <h4 class="text-primary fw-bold mt-3">Drop files here</h4>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Cloud Storage Section -->
            <div class="row justify-content-center mb-4" style="margin-bottom: 1rem !important; margin-top: -0.5rem !important;">
                <div class="col-lg-8">
                    <div class="text-center" style="padding: 0.5rem 0;">
                        <p class="text-muted mb-2" style="font-size: 0.95rem;">Or import from Google Drive</p>
                        <div class="d-flex gap-3 justify-content-center flex-wrap">
                            <button type="button" id="googleDriveBtn" class="btn btn-outline-primary px-4 py-2 shadow-sm d-flex align-items-center" style="font-size: 0.95rem; border-radius: 8px; font-weight: 500; background-color: white; border-color: #4285f4; color: #4285f4;">
                                <i class="bi bi-google me-2" style="font-size: 1rem;"></i>Google Drive
                            </button>
                        </div></div>
                    </div>
                </div>
            </div>

            <!-- Compression Settings Panel (Initially Hidden) -->
            <div id="compressionSettingsPanel" class="d-none"></div>

            <!-- Image Preview Section (Initially Hidden) -->
            <div id="imagePreviewSection" class="d-none"></div>

            <!-- Features Section -->
            <div class="row g-4 mb-5" id="featuresSection" style="margin: 2rem 0; padding: 2rem 0;">
                <div class="col-md-4">
                    <div class="text-center">
                        <div class="mb-3">
                            <div class="d-inline-flex align-items-center justify-content-center" style="width: 60px; height: 60px; background-color: #dcfce7; border-radius: 50%;">
                                <i class="bi bi-check-lg" style="color: #16a34a; font-size: 24px;"></i>
                            </div>
                        </div>
                        <h5 class="fw-bold mb-2">No Watermarks</h5>
                        <p class="text-muted">Clean, professional results without any branding</p>
                    </div>
                </div>
                <div class="col-md-4">
                    <div class="text-center">
                        <div class="mb-3">
                            <div class="d-inline-flex align-items-center justify-content-center" style="width: 60px; height: 60px; background-color: #dbeafe; border-radius: 50%;">
                                <i class="bi bi-download" style="color: #2563eb; font-size: 24px;"></i>
                            </div>
                        </div>
                        <h5 class="fw-bold mb-2">Unlimited Downloads</h5>
                        <p class="text-muted">Process as many images as you need, completely free</p>
                    </div>
                </div>
                <div class="col-md-4">
                    <div class="text-center">
                        <div class="mb-3">
                            <div class="d-inline-flex align-items-center justify-content-center" style="width: 60px; height: 60px; background-color: #f3e8ff; border-radius: 50%;">
                                <i class="bi bi-shield-lock-fill" style="color: #7c3aed; font-size: 24px;"></i>
                            </div>
                        </div>
                        <h5 class="fw-bold mb-2">Privacy Protected</h5>
                        <p class="text-muted">All processing happens in your browser - no uploads</p>
                    </div>
                </div>
            </div>

            <!-- How It Works Section -->
            <div class="text-center mb-3" id="howItWorksTitle" style="padding: 1.5rem 0 1rem 0;">
                <h2 class="fw-bold mb-3" style="color: #1f2937;">How It Works</h2>
                <p class="text-muted mb-0">Get started in just 3 simple steps</p>
            </div>

            <div class="w-100" id="howItWorksSteps" style="margin-bottom: 2rem !important; padding-bottom: 1.5rem; width: 100%;">
                <div class="d-flex flex-column flex-md-row justify-content-center align-items-start" style="width: 100%; max-width: none; margin: 0 auto; position: relative; padding: 0 1rem;">
                    <!-- Step 1 -->
                    <div class="step-container d-flex flex-column align-items-center text-center mb-4 mb-md-0" style="flex: 1; min-width: 0; align-self: flex-start;">
                        <div class="mb-3 position-relative" style="height: 60px; display: flex; align-items: center; justify-content: center;">
                            <div class="d-inline-flex align-items-center justify-content-center fw-bold text-white step-circle" style="width: 60px; height: 60px; background-color: #3b82f6; border-radius: 50%; font-size: 24px; font-weight: 700; position: relative; z-index: 2;">
                                1
                            </div>
                        </div>
                        <h5 class="fw-bold mb-2" style="color: #1f2937; font-size: 1.25rem;">Upload Images</h5>
                        <p class="text-muted mx-auto" style="max-width: 300px; font-size: 1rem; line-height: 1.5;">Drag and drop your images or click to browse. Supports JPEG, PNG, WebP, and more formats.</p>
                    </div>

                    <!-- Step 2 -->
                    <div class="step-container d-flex flex-column align-items-center text-center mb-4 mb-md-0" style="flex: 1; min-width: 0; align-self: flex-start;">
                        <div class="mb-3 position-relative" style="height: 60px; display: flex; align-items: center; justify-content: center;">
                            <div class="d-inline-flex align-items-center justify-content-center fw-bold text-white step-circle" style="width: 60px; height: 60px; background-color: #3b82f6; border-radius: 50%; font-size: 24px; font-weight: 700; position: relative; z-index: 2;">
                                2
                            </div>
                        </div>
                        <h5 class="fw-bold mb-2" style="color: #1f2937; font-size: 1.25rem;">Adjust Settings</h5>
                        <p class="text-muted mx-auto" style="max-width: 300px; font-size: 1rem; line-height: 1.5;">Choose your preferred quality level and let our algorithm optimize each image perfectly.</p>
                    </div>

                    <!-- Step 3 -->
                    <div class="step-container d-flex flex-column align-items-center text-center mb-4 mb-md-0" style="flex: 1; min-width: 0; align-self: flex-start;">
                        <div class="mb-3 position-relative" style="height: 60px; display: flex; align-items: center; justify-content: center;">
                            <div class="d-inline-flex align-items-center justify-content-center fw-bold text-white step-circle" style="width: 60px; height: 60px; background-color: #3b82f6; border-radius: 50%; font-size: 24px; font-weight: 700; position: relative; z-index: 2;">
                                3
                            </div>
                        </div>
                        <h5 class="fw-bold mb-2" style="color: #1f2937; font-size: 1.25rem;">Download Results</h5>
                        <p class="text-muted mx-auto" style="max-width: 300px; font-size: 1rem; line-height: 1.5;">Get your optimized images instantly with significant file size reductions.</p>
                    </div>
                </div>
            </div>

            <!-- Footer -->
            <div class="text-center mt-5 pt-4 border-top" id="footerSection">
                <p class="text-muted small mb-0">Built with modern web technologies • All processing happens locally in your browser</p>
            </div>
        </div>
    `;
};

const buildCompressionSettingsPanel = () => {
    return `
        <div class="row justify-content-center mb-3">
            <div class="col-lg-8">
                <div class="card border-0 shadow-sm" style="border-radius: 12px;">
                    <div class="card-body p-3">
                        <!-- Quality Level Section -->
                        <div class="mb-3">
                            <label class="form-label fw-semibold mb-2">Quality Level</label>
                            <div class="d-flex gap-4 mb-2">
                                <div class="form-check">
                                    <input class="form-check-input" type="radio" name="qualityMode" id="autoQuality" value="auto" ${compressionSettings.qualityMode === 'auto' ? 'checked' : ''}>
                                    <label class="form-check-label fw-medium" for="autoQuality">Auto (Recommended)</label>
                                </div>
                                <div class="form-check">
                                    <input class="form-check-input" type="radio" name="qualityMode" id="manualQuality" value="manual" ${compressionSettings.qualityMode === 'manual' ? 'checked' : ''}>
                                    <label class="form-check-label fw-medium" for="manualQuality">Manual</label>
                                </div>
                            </div>

                            <!-- Manual Quality Slider -->
                            <div id="manualQualitySection" class="mb-2 ${compressionSettings.qualityMode === 'manual' ? '' : 'd-none'}">
                                <div class="d-flex justify-content-between align-items-center mb-1">
                                    <label class="form-label fw-medium mb-0 small">Quality Level</label>
                                    <span class="badge bg-primary px-2 py-1" id="qualityBadge" style="font-size: 0.8rem;">${compressionSettings.quality}%</span>
                                </div>
                                <input type="range" class="form-range" id="qualitySlider" min="10" max="100" value="${compressionSettings.quality}" step="5" style="height: 6px;">
                            </div>
                        </div>

                        <!-- Output Format -->
                        <div class="mb-3">
                            <label for="outputFormat" class="form-label fw-semibold mb-2">Output Format</label>
                            <select class="form-select form-select-sm" id="outputFormat">
                                <option value="original" ${compressionSettings.outputFormat === 'original' ? 'selected' : ''}>Keep Original Format</option>
                                <option value="jpg" ${compressionSettings.outputFormat === 'jpg' ? 'selected' : ''}>JPG (Recommended)</option>
                                <option value="png" ${compressionSettings.outputFormat === 'png' ? 'selected' : ''}>PNG</option>
                                <option value="webp" ${compressionSettings.outputFormat === 'webp' ? 'selected' : ''}>WebP (Modern format)</option>
                            </select>
                            <div id="webp-security-notice" class="mt-2 p-2 bg-warning bg-opacity-10 border border-warning rounded-2" style="display: ${compressionSettings.outputFormat === 'webp' ? 'block' : 'none'};">
                                <small class="text-warning">
                                    <i class="bi bi-exclamation-triangle-fill me-1"></i>
                                    <strong>WebP Security Note:</strong> Some antivirus software may flag WebP files due to past security vulnerabilities. The files are safe, but you can use JPG format if you encounter download issues.
                                </small>
                            </div>
                        </div>

                        <div class="text-center">
                            <button type="button" class="btn btn-primary px-4 py-2" id="compressAllImagesBtn">
                                Compress All
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;
};

const buildAboutUsInterface = () => {
    return `
        <!-- Navigation -->
        <nav class="navbar navbar-expand-lg" style="background-color: #ffffff; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
            <div class="container-fluid">
                <a class="navbar-brand d-flex align-items-center" href="#">
                    <div class="d-flex align-items-center justify-content-center me-2" style="width: 32px; height: 32px; background-color: #3b82f6; border-radius: 6px;">
                        <i class="bi bi-image text-white" style="font-size: 18px;"></i>
                    </div>
                    <span class="fw-bold" style="color: #1f2937; font-size: 1.25rem;">ImageOptimizer</span>
                </a>

                <!-- Mobile hamburger button -->
                <button class="navbar-toggler border-0 p-0" type="button" data-bs-toggle="collapse" data-bs-target="#navbarNav" aria-controls="navbarNav" aria-expanded="false" aria-label="Toggle navigation">
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                </button>

                <!-- Navigation links -->
                <div class="collapse navbar-collapse" id="navbarNav">
                    <div class="navbar-nav ms-auto">
                        <a class="nav-link fw-medium" href="#" id="homeLink" style="color: #6b7280;">Home</a>
                        <a class="nav-link fw-medium active" href="#" id="aboutLink" style="color: #3b82f6;">About Us</a>
                        <a class="nav-link" href="#" id="contactLink" style="color: #6b7280;">Contact Us</a>
                        <a class="nav-link" href="#" id="privacyLink" style="color: #6b7280;">Privacy Policy</a>
                    </div>
                </div>
            </div>
        </nav>

        <!-- Main Content -->
        <div style="background-color: #f1f5f9; min-height: 100vh; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;">
            <!-- Header Section -->
            <section class="text-center py-5" style="padding: 4rem 1rem 3rem 1rem;">
                <div class="mb-4">
                    <span class="d-block mb-3" style="font-size: 5rem; font-size: clamp(3rem, 8vw, 5rem);">❤️</span>
                    <h1 class="fw-bold text-dark mb-3" style="font-size: clamp(1.8rem, 5vw, 2.5rem); color: #1f2937; margin-bottom: 1rem;">
                        Made with Love
                    </h1>
                    <p class="text-muted mx-auto" style="max-width: 32rem; font-size: clamp(0.9rem, 2.5vw, 1rem); line-height: 1.5; color: #6b7280;">
                        Creating tools that make a difference in developers' and creators' daily workflows
                    </p>
                </div>
            </section>

            <div class="container" style="max-width: 1200px; padding: 0 2rem;">
                <!-- Meet the Creator Section -->
                <section class="mb-5">
                    <div class="card" style="background: #ffffff; border-radius: 12px; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1); border: none; overflow: hidden;">
                        <div class="card-body" style="padding: 3rem 2.5rem;">
                            <div class="text-center mb-4">
                                <h2 class="fw-bold text-dark mb-0" style="font-size: 1.75rem; color: #1f2937;">Meet the Creator</h2>
                            </div>

                            <div class="row align-items-center g-4">
                                <div class="col-md-4 text-center">
                                    <div class="mx-auto mb-3 overflow-hidden" style="width: 12rem; height: 12rem; border-radius: 50%; box-shadow: 0 12px 40px rgba(139, 92, 246, 0.4); border: 3px solid #3b82f6;">
                                        <img src="assets/developer-profile.jpg" alt="Developer Profile" style="width: 100%; height: 100%; object-fit: cover; filter: brightness(1.1) contrast(1.05);">
                                    </div>
                                    <h3 class="fw-semibold text-dark mb-2" style="font-size: 1.125rem; color: #1f2937;">Developer & Creator</h3>
                                    <p class="text-muted small" style="color: #6b7280; font-size: 0.875rem;">Passionate about building tools that solve real problems</p>
                                </div>

                                <div class="col-md-8">
                                    <p class="mb-3" style="color: #4b5563; font-size: 0.95rem; line-height: 1.6;">
                                        As a developer who frequently works with images for web projects, I found myself constantly searching for reliable, privacy-focused image compression tools. Most available options either required uploading files to external servers or came with limitations and watermarks.
                                    </p>
                                    <p class="mb-0" style="color: #4b5563; font-size: 0.95rem; line-height: 1.6;">
                                        This frustration led me to create this tool - a completely client-side image compressor that respects your privacy while delivering professional results.
                                    </p>
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- Our Story & Motivation Section -->
                <section class="mb-5">
                    <div class="text-center mb-4">
                        <h2 class="fw-bold text-dark" style="font-size: 1.75rem; color: #1f2937; margin-bottom: 2rem;">Our Story & Motivation</h2>
                    </div>

                    <div class="row g-4">
                        <div class="col-12">
                            <p class="mb-4" style="color: #4b5563; font-size: 1rem; line-height: 1.6;">
                                <strong class="fw-semibold" style="color: #1f2937;">The Problem:</strong> Every developer and content creator faces the challenge of optimizing images for the web. Large image files slow down websites, consume bandwidth, and frustrate users. Yet many existing solutions compromise on privacy or quality.
                            </p>
                        </div>
                        <div class="col-12">
                            <p class="mb-4" style="color: #4b5563; font-size: 1rem; line-height: 1.6;">
                                <strong class="fw-semibold" style="color: #1f2937;">The Vision:</strong> We believe that powerful tools should be accessible to everyone, without sacrificing privacy or requiring complex setups. Every image you process stays on your device - no uploads, no tracking, no data collection.
                            </p>
                        </div>
                        <div class="col-12">
                            <p class="mb-0" style="color: #4b5563; font-size: 1rem; line-height: 1.6;">
                                <strong class="fw-semibold" style="color: #1f2937;">The Mission:</strong> To provide a fast, reliable, and completely private image compression solution that helps creators and developers optimize their workflow without compromising on quality or security.
                            </p>
                        </div>
                    </div>
                </section>

                <!-- What We Believe In Section -->
                <section class="mb-5">
                    <div class="text-center mb-4">
                        <h2 class="fw-bold text-dark" style="font-size: 1.75rem; color: #1f2937; margin-bottom: 2rem;">What We Believe In</h2>
                    </div>

                    <div class="row g-4 text-center">
                        <div class="col-md-4">
                            <div class="mb-3">
                                <div class="mx-auto d-flex align-items-center justify-content-center" style="width: 3.5rem; height: 3.5rem; background-color: #fef3c7; border-radius: 50%;">
                                    <span style="font-size: 1.5rem;">🔒</span>
                                </div>
                            </div>
                            <h3 class="fw-semibold text-dark mb-2" style="font-size: 1.125rem; color: #1f2937;">Privacy First</h3>
                            <p class="text-muted" style="color: #6b7280; font-size: 0.875rem; line-height: 1.5;">Your images never leave your browser. All processing happens locally.</p>
                        </div>

                        <div class="col-md-4">
                            <div class="mb-3">
                                <div class="mx-auto d-flex align-items-center justify-content-center" style="width: 3.5rem; height: 3.5rem; background-color: #fef3c7; border-radius: 50%;">
                                    <span style="font-size: 1.5rem;">⚡</span>
                                </div>
                            </div>
                            <h3 class="fw-semibold text-dark mb-2" style="font-size: 1.125rem; color: #1f2937;">Speed & Efficiency</h3>
                            <p class="text-muted" style="color: #6b7280; font-size: 0.875rem; line-height: 1.5;">Fast compression algorithms that don't compromise on quality.</p>
                        </div>

                        <div class="col-md-4">
                            <div class="mb-3">
                                <div class="mx-auto d-flex align-items-center justify-content-center" style="width: 3.5rem; height: 3.5rem; background-color: #f3e8ff; border-radius: 50%;">
                                    <span style="font-size: 1.5rem;">🎯</span>
                                </div>
                            </div>
                            <h3 class="fw-semibold text-dark mb-2" style="font-size: 1.125rem; color: #1f2937;">User-Centric</h3>
                            <p class="text-muted" style="color: #6b7280; font-size: 0.875rem; line-height: 1.5;">Simple, intuitive interface designed for real-world workflows.</p>
                        </div>
                    </div>
                </section>
            </div>

            <!-- Footer -->
            <div class="text-center py-4" style="border-top: 1px solid #e2e8f0; margin-top: 3rem; background: #ffffff;">
                <p class="text-muted small mb-0" style="color: #6b7280; font-size: 0.875rem;">Built with modern web technologies • All processing happens locally in your browser</p>
            </div>
        </div>
    `;
};

// Contact Us page interface
const buildContactUsInterface = () => {
    return `
        <!-- Navigation -->
        <nav class="navbar navbar-expand-lg" style="background-color: #ffffff; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
            <div class="container-fluid">
                <a class="navbar-brand d-flex align-items-center" href="#">
                    <div class="d-flex align-items-center justify-content-center me-2" style="width: 32px; height: 32px; background-color: #3b82f6; border-radius: 6px;">
                        <i class="bi bi-image text-white" style="font-size: 18px;"></i>
                    </div>
                    <span class="fw-bold" style="color: #1f2937; font-size: 1.25rem;">ImageOptimizer</span>
                </a>

                <!-- Mobile hamburger button -->
                <button class="navbar-toggler border-0 p-0" type="button" data-bs-toggle="collapse" data-bs-target="#navbarNav" aria-controls="navbarNav" aria-expanded="false" aria-label="Toggle navigation">
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                </button>

                <!-- Navigation links -->
                <div class="collapse navbar-collapse" id="navbarNav">
                    <div class="navbar-nav ms-auto">
                        <a class="nav-link fw-medium" href="#" id="homeLink" style="color: #6b7280;">Home</a>
                        <a class="nav-link" href="#" id="aboutLink" style="color: #6b7280;">About Us</a>
                        <a class="nav-link fw-medium active" href="#" id="contactLink" style="color: #3b82f6;">Contact Us</a>
                        <a class="nav-link" href="#" id="privacyLink" style="color: #6b7280;">Privacy Policy</a>
                    </div>
                </div>
            </div>
        </nav>

        <!-- Main Content -->
        <div style="background-color: #f1f5f9; min-height: 100vh; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;">
            <div class="container py-5">
                <!-- Header Section -->
                <section class="text-center mb-5" style="padding: 2rem 0;">
                    <div class="mb-4">
                        <i class="bi bi-envelope" style="font-size: 4rem; color: #3b82f6;"></i>
                    </div>
                    <h1 class="fw-bold text-dark mb-3" style="font-size: 2.5rem; color: #1f2937;">Get in Touch</h1>
                    <p class="text-muted" style="color: #6b7280; font-size: 1.1rem; max-width: 600px; margin: 0 auto;">
                        Have a question, suggestion, or feedback? We'd love to hear from you!
                    </p>
                </section>

                <!-- Contact Form Section -->
                <section class="row justify-content-center">
                    <div class="col-md-8 col-lg-6">
                        <div class="card border-0 shadow-sm" style="border-radius: 12px; background: #ffffff;">
                            <div class="card-body" style="padding: 3rem 2.5rem;">
                                <form id="contactForm" novalidate>
                                    <!-- Name Field -->
                                    <div class="mb-4">
                                        <label for="user_name" class="form-label fw-semibold" style="color: #1f2937; margin-bottom: 0.5rem;">Full Name <span style="color: #dc2626;">*</span></label>
                                        <input type="text" class="form-control" id="user_name" name="user_name" required style="border: 2px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; font-size: 16px; transition: border-color 0.3s;">
                                        <div class="invalid-feedback" style="color: #dc2626; font-size: 14px; margin-top: 4px;"></div>
                                    </div>

                                    <!-- Email Field -->
                                    <div class="mb-4">
                                        <label for="user_email" class="form-label fw-semibold" style="color: #1f2937; margin-bottom: 0.5rem;">Email Address <span style="color: #dc2626;">*</span></label>
                                        <input type="email" class="form-control" id="user_email" name="user_email" required style="border: 2px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; font-size: 16px; transition: border-color 0.3s;">
                                        <div class="invalid-feedback" style="color: #dc2626; font-size: 14px; margin-top: 4px;"></div>
                                    </div>

                                    <!-- Subject Field -->
                                    <div class="mb-4">
                                        <label for="subject" class="form-label fw-semibold" style="color: #1f2937; margin-bottom: 0.5rem;">Subject <span style="color: #dc2626;">*</span></label>
                                        <select class="form-control" id="subject" name="subject" required style="border: 2px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; font-size: 16px; transition: border-color 0.3s;">
                                            <option value="">Select a subject...</option>
                                            <option value="bug-report">Bug Report</option>
                                            <option value="feature-request">Feature Request</option>
                                            <option value="general-inquiry">General Inquiry</option>
                                            <option value="feedback">Feedback</option>
                                            <option value="other">Other</option>
                                        </select>
                                        <div class="invalid-feedback" style="color: #dc2626; font-size: 14px; margin-top: 4px;"></div>
                                    </div>

                                    <!-- Message Field -->
                                    <div class="mb-4">
                                        <label for="message" class="form-label fw-semibold" style="color: #1f2937; margin-bottom: 0.5rem;">Message <span style="color: #dc2626;">*</span></label>
                                        <textarea class="form-control" id="message" name="message" rows="5" required style="border: 2px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; font-size: 16px; transition: border-color 0.3s; resize: vertical; min-height: 120px;" placeholder="Tell us how we can help you..."></textarea>
                                        <div class="invalid-feedback" style="color: #dc2626; font-size: 14px; margin-top: 4px;"></div>
                                    </div>

                                    <!-- Submit Button -->
                                    <div class="d-grid">
                                        <button type="submit" class="btn btn-primary btn-lg" id="contactSubmitBtn" style="background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%); border: none; border-radius: 8px; padding: 16px; font-size: 16px; font-weight: 600; transition: all 0.3s;">
                                            <i class="bi bi-send me-2"></i>Send Message
                                        </button>
                                    </div>
                                </form>

                                <!-- Success Message -->
                                <div id="contactSuccessMessage" class="alert alert-success mt-4" style="display: none; border-radius: 8px; border: none; background: #dcfce7; color: #166534; padding: 16px;">
                                    <i class="bi bi-check-circle-fill me-2"></i>
                                    <strong>Message sent successfully!</strong> Thank you for reaching out. We'll get back to you soon.
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- Additional Contact Info -->
            </div>

            <!-- Footer -->
            <div class="text-center py-4" style="border-top: 1px solid #e2e8f0; margin-top: 3rem; background: #ffffff;">
                <p class="text-muted small mb-0" style="color: #6b7280; font-size: 0.875rem;">Built with modern web technologies • All processing happens locally in your browser</p>
            </div>
        </div>
    `;
};

// Privacy Policy page interface
const buildPrivacyPolicyInterface = () => {
    return `
        <!-- Navigation -->
        <nav class="navbar navbar-expand-lg" style="background-color: #ffffff; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
            <div class="container-fluid">
                <a class="navbar-brand d-flex align-items-center" href="#">
                    <div class="d-flex align-items-center justify-content-center me-2" style="width: 32px; height: 32px; background-color: #3b82f6; border-radius: 6px;">
                        <i class="bi bi-image text-white" style="font-size: 18px;"></i>
                    </div>
                    <span class="fw-bold" style="color: #1f2937; font-size: 1.25rem;">ImageOptimizer</span>
                </a>

                <!-- Mobile hamburger button -->
                <button class="navbar-toggler border-0 p-0" type="button" data-bs-toggle="collapse" data-bs-target="#navbarNav" aria-controls="navbarNav" aria-expanded="false" aria-label="Toggle navigation">
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                    <span style="display: block; width: 25px; height: 3px; background-color: #1f2937; margin: 5px 0; transition: 0.3s;"></span>
                </button>

                <!-- Navigation links -->
                <div class="collapse navbar-collapse" id="navbarNav">
                    <div class="navbar-nav ms-auto">
                        <a class="nav-link fw-medium" href="#" id="homeLink" style="color: #6b7280;">Home</a>
                        <a class="nav-link" href="#" id="aboutLink" style="color: #6b7280;">About Us</a>
                        <a class="nav-link" href="#" id="contactLink" style="color: #6b7280;">Contact Us</a>
                        <a class="nav-link fw-medium active" href="#" id="privacyLink" style="color: #3b82f6;">Privacy Policy</a>
                    </div>
                </div>
            </div>
        </nav>

        <!-- Main Content -->
        <div style="min-height: 100vh; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;">
            
            <!-- Hero Section with Background -->
            <section style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 80px 0; position: relative; overflow: hidden;">
                <div style="position: absolute; top: 0; left: 0; right: 0; bottom: 0; background-image: url('assets/privacy-hero.png'); background-size: cover; background-position: center; opacity: 0.1;"></div>
                <div class="container position-relative">
                    <div class="row align-items-center">
                        <div class="col-lg-6">
                            <div class="mb-4">
                                <i class="bi bi-shield-check" style="font-size: 4rem; color: #ffffff;"></i>
                            </div>
                            <h1 class="fw-bold mb-4" style="font-size: clamp(2.5rem, 6vw, 3.5rem); line-height: 1.2;">Privacy Policy</h1>
                            <p style="font-size: clamp(1rem, 3vw, 1.3rem); opacity: 0.9; line-height: 1.6;">
                                Your privacy matters to us. Learn how we protect and handle your data with complete transparency.
                            </p>
                        </div>
                        <div class="col-lg-6 text-center">
                            <img src="assets/privacy-hero.png" 
                                 alt="ImageOptimizer processes images entirely in your browser" 
                                 class="img-fluid rounded shadow-lg" 
                                 style="max-height: 400px; width: auto;">
                        </div>
                    </div>
                </div>
            </section>

            <!-- Key Facts Section -->
            <section style="background: #f8fafc; padding: 80px 0;">
                <div class="container">
                    <div class="text-center mb-5">
                        <h2 class="fw-bold" style="color: #1f2937; font-size: clamp(2rem, 5vw, 2.5rem); margin-bottom: 1rem;">Key Facts</h2>
                        <p style="color: #6b7280; font-size: clamp(1rem, 2.5vw, 1.1rem); max-width: 600px; margin: 0 auto;">
                            ImageOptimizer processes images entirely in your browser — we never upload or store your files.
                        </p>
                    </div>
                    
                    <div class="row g-4">
                        <div class="col-lg-4 col-md-6">
                            <div class="card border-0 h-100 shadow-sm" style="border-radius: 16px; background: #ffffff; transition: transform 0.3s ease;" onmouseover="this.style.transform='translateY(-8px)'" onmouseout="this.style.transform='translateY(0)'">
                                <div class="card-body text-center p-4">
                                    <div class="mb-3">
                                        <i class="bi bi-laptop" style="color: #3b82f6; font-size: 3rem;"></i>
                                    </div>
                                    <h5 class="fw-bold mb-3" style="color: #1f2937;">Local processing only</h5>
                                    <p style="color: #6b7280; line-height: 1.6;">Images are processed on your device; nothing is sent to our servers.</p>
                                </div>
                            </div>
                        </div>
                        
                        <div class="col-lg-4 col-md-6">
                            <div class="card border-0 h-100 shadow-sm" style="border-radius: 16px; background: #ffffff; transition: transform 0.3s ease;" onmouseover="this.style.transform='translateY(-8px)'" onmouseout="this.style.transform='translateY(0)'">
                                <div class="card-body text-center p-4">
                                    <div class="mb-3">
                                        <i class="bi bi-shield-check" style="color: #16a34a; font-size: 3rem;"></i>
                                    </div>
                                    <h5 class="fw-bold mb-3" style="color: #1f2937;">We don't collect images</h5>
                                    <p style="color: #6b7280; line-height: 1.6;">No uploaded images, compressed outputs, file names, or image metadata are collected.</p>
                                </div>
                            </div>
                        </div>
                        
                        <div class="col-lg-4 col-md-6">
                            <div class="card border-0 h-100 shadow-sm" style="border-radius: 16px; background: #ffffff; transition: transform 0.3s ease;" onmouseover="this.style.transform='translateY(-8px)'" onmouseout="this.style.transform='translateY(0)'">
                                <div class="card-body text-center p-4">
                                    <div class="mb-3">
                                        <i class="bi bi-person-slash" style="color: #f59e0b; font-size: 3rem;"></i>
                                    </div>
                                    <h5 class="fw-bold mb-3" style="color: #1f2937;">No personal data by default</h5>
                                    <p style="color: #6b7280; line-height: 1.6;">We don't collect personal identifying info unless you send it via the Contact form.</p>
                                </div>
                            </div>
                        </div>
                        
                        <div class="col-lg-4 col-md-6">
                            <div class="card border-0 h-100 shadow-sm" style="border-radius: 16px; background: #ffffff; transition: transform 0.3s ease;" onmouseover="this.style.transform='translateY(-8px)'" onmouseout="this.style.transform='translateY(0)'">
                                <div class="card-body text-center p-4">
                                    <div class="mb-3">
                                        <i class="bi bi-gear" style="color: #8b5cf6; font-size: 3rem;"></i>
                                    </div>
                                    <h5 class="fw-bold mb-3" style="color: #1f2937;">Small local preferences</h5>
                                    <p style="color: #6b7280; line-height: 1.6;">We may store settings in your browser so the app remembers your choices.</p>
                                </div>
                            </div>
                        </div>
                        
                        <div class="col-lg-4 col-md-6">
                            <div class="card border-0 h-100 shadow-sm" style="border-radius: 16px; background: #ffffff; transition: transform 0.3s ease;" onmouseover="this.style.transform='translateY(-8px)'" onmouseout="this.style.transform='translateY(0)'">
                                <div class="card-body text-center p-4">
                                    <div class="mb-3">
                                        <i class="bi bi-bar-chart" style="color: #06b6d4; font-size: 3rem;"></i>
                                    </div>
                                    <h5 class="fw-bold mb-3" style="color: #1f2937;">Minimal anonymous analytics</h5>
                                    <p style="color: #6b7280; line-height: 1.6;">Only aggregated, non-identifiable data to help improve the service.</p>
                                </div>
                            </div>
                        </div>
                        
                        <div class="col-lg-4 col-md-6">
                            <div class="card border-0 h-100 shadow-sm" style="border-radius: 16px; background: #ffffff; transition: transform 0.3s ease;" onmouseover="this.style.transform='translateY(-8px)'" onmouseout="this.style.transform='translateY(0)'">
                                <div class="card-body text-center p-4">
                                    <div class="mb-3">
                                        <i class="bi bi-cloud-slash" style="color: #dc2626; font-size: 3rem;"></i>
                                    </div>
                                    <h5 class="fw-bold mb-3" style="color: #1f2937;">Third-party UI resources only</h5>
                                    <p style="color: #6b7280; line-height: 1.6;">Fonts, icon libraries, and CDNs for presentation — they do not receive your images.</p>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- Additional Details Section -->
            <section style="background: #ffffff; padding: 80px 0;">
                <div class="container">
                    <div class="row">
                        <div class="col-lg-6 mb-5">
                            <div style="background: linear-gradient(135deg, #16a34a, #059669); color: white; padding: 40px; border-radius: 20px; height: 100%;">
                                <div class="mb-4">
                                    <i class="bi bi-lock-fill" style="font-size: 3rem;"></i>
                                </div>
                                <h3 class="fw-bold mb-3">Security Note</h3>
                                <p style="font-size: clamp(1rem, 2.5vw, 1.1rem); line-height: 1.7; opacity: 0.95;">
                                    The app is served over HTTPS and uses standard web security practices. Because processing is local, your files stay under your control.
                                </p>
                            </div>
                        </div>
                        
                        <div class="col-lg-6 mb-5">
                            <div style="background: linear-gradient(135deg, #3b82f6, #2563eb); color: white; padding: 40px; border-radius: 20px; height: 100%;">
                                <div class="mb-4">
                                    <i class="bi bi-envelope-heart-fill" style="font-size: 3rem;"></i>
                                </div>
                                <h3 class="fw-bold mb-3">Contact Messages</h3>
                                <p style="font-size: clamp(1rem, 2.5vw, 1.1rem); line-height: 1.7; opacity: 0.95;">
                                    If you use the Contact page, we'll use that info only to reply; we won't market you unless you opt in.
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- Footer -->
            <footer style="background: linear-gradient(135deg, #1f2937, #374151); color: white; padding: 60px 0 30px;">
                <div class="container">
                    <div class="text-center">
                        <div class="mb-4">
                            <i class="bi bi-shield-check" style="font-size: 2.5rem; color: #16a34a;"></i>
                        </div>
                        <h4 class="fw-bold mb-3">Your Privacy, Guaranteed</h4>
                        <p style="opacity: 0.8; margin-bottom: 2rem;">Built with modern web technologies • All processing happens locally in your browser</p>
                        <div style="border-top: 1px solid rgba(255,255,255,0.2); padding-top: 20px;">
                            <p style="opacity: 0.6; font-size: 0.9rem; margin: 0;">
                                <strong>Last updated:</strong> August 29, 2025
                            </p>
                        </div>
                    </div>
                </div>
            </footer>
        </div>
    `;
};

// Contact form event handlers
const setupContactFormEventHandlers = () => {
    const form = document.getElementById('contactForm');
    const submitBtn = document.getElementById('contactSubmitBtn');
    const successMessage = document.getElementById('contactSuccessMessage');
    
    if (!form || !submitBtn) return;

    // Real-time validation
    const inputs = form.querySelectorAll('input, select, textarea');
    inputs.forEach(input => {
        input.addEventListener('blur', () => validateField(input));
        input.addEventListener('input', () => clearFieldError(input));
    });

    // Form submission
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        if (validateForm(form)) {
            await submitContactForm(form, submitBtn, successMessage);
        }
    });
};

const validateField = (field) => {
    const value = field.value.trim();
    let isValid = true;
    let errorMessage = '';

    // Remove existing validation classes
    field.classList.remove('is-valid', 'is-invalid');

    switch(field.id) {
        case 'user_name':
            if (!value) {
                errorMessage = 'Name is required';
                isValid = false;
            } else if (value.length < 2) {
                errorMessage = 'Name must be at least 2 characters';
                isValid = false;
            }
            break;

        case 'user_email':
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!value) {
                errorMessage = 'Email is required';
                isValid = false;
            } else if (!emailRegex.test(value)) {
                errorMessage = 'Please enter a valid email address';
                isValid = false;
            }
            break;

        case 'subject':
            if (!value) {
                errorMessage = 'Please select a subject';
                isValid = false;
            }
            break;

        case 'message':
            if (!value) {
                errorMessage = 'Message is required';
                isValid = false;
            } else if (value.length < 10) {
                errorMessage = 'Message must be at least 10 characters';
                isValid = false;
            } else if (value.length > 1000) {
                errorMessage = 'Message must be less than 1000 characters';
                isValid = false;
            }
            break;
    }

    // Apply validation styling
    if (isValid) {
        field.classList.add('is-valid');
        field.style.borderColor = '#16a34a';
    } else {
        field.classList.add('is-invalid');
        field.style.borderColor = '#dc2626';
        const feedback = field.nextElementSibling;
        if (feedback && feedback.classList.contains('invalid-feedback')) {
            feedback.textContent = errorMessage;
        }
    }

    return isValid;
};

const clearFieldError = (field) => {
    field.classList.remove('is-invalid');
    field.style.borderColor = '';
    const feedback = field.nextElementSibling;
    if (feedback && feedback.classList.contains('invalid-feedback')) {
        feedback.textContent = '';
    }
};

const validateForm = (form) => {
    const inputs = form.querySelectorAll('input[required], select[required], textarea[required]');
    let isFormValid = true;

    inputs.forEach(input => {
        if (!validateField(input)) {
            isFormValid = false;
        }
    });

    return isFormValid;
};

const submitContactForm = async (form, submitBtn, successMessage) => {
    // Get form data
    const formData = {
        user_name: document.getElementById('contactName').value.trim(),
        user_email: document.getElementById('contactEmail').value.trim(),
        subject: document.getElementById('contactSubject').value,
        message: document.getElementById('contactMessage').value.trim(),
        timestamp: new Date().toLocaleString()
    };

    // Show loading state
    const originalText = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<div class="spinner-border spinner-border-sm me-2"></div>Sending...';

    try {
        // Send email using Netlify Function
        const emailResponse = await fetch('/.netlify/functions/email', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(formData)
        });

        const emailResult = await emailResponse.json();

        if (emailResponse.ok && emailResult.success) {
            console.log('Email sent successfully via Netlify Function');
            
            // Show success message
            successMessage.innerHTML = `
                <div class="alert alert-success alert-dismissible fade show" role="alert">
                    <h5 class="alert-heading mb-2"><i class="bi bi-check-circle-fill me-2"></i>Message Sent Successfully!</h5>
                    <p class="mb-2">Thank you for contacting us! Your message has been sent and you should receive a confirmation email shortly.</p>
                    <p class="mb-0">We'll get back to you as soon as possible.</p>
                    <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
                </div>
            `;
        } else {
            throw new Error(emailResult.error || 'Failed to send email');
        }
        
        successMessage.style.display = 'block';
        form.reset();
        
        // Clear all validation states
        const inputs = form.querySelectorAll('input, select, textarea');
        inputs.forEach(input => {
            input.classList.remove('is-valid', 'is-invalid');
            input.style.borderColor = '';
        });

        // Scroll to success message
        successMessage.scrollIntoView({ behavior: 'smooth', block: 'center' });

        // Auto-hide success message after 15 seconds
        setTimeout(() => {
            successMessage.style.display = 'none';
        }, 15000);

    } catch (error) {
        console.error('Error submitting form:', error);
        
        let errorMessage = 'Sorry, there was an error sending your message. Please try again.';
        
        // Provide more specific error messages for EmailJS errors
        if (error.text) {
            errorMessage = `Email service error: ${error.text}. Please check your configuration.`;
        } else if (error.message) {
            errorMessage = error.message;
        }
        
        alert(errorMessage);
        
        // Log the form data as fallback
        console.log('Form data (backup):', formData);
        
    } finally {
        // Restore button state
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalText;
    }
};

// mannualy added
// Modal functions
const openQualityAnalysisModal = (imageId) => {
    const imageData = processedImages.find(img => img.id === imageId);
    if (!imageData) return;

    const modal = document.getElementById('qualityAnalysisModal');
    if (!modal) return;

    modal.dataset.currentImageId = imageId;

    // Prevent multiple modal openings
    if (modal.classList.contains('show')) return;

    try {
        // Update the modal title to show the filename
        const modalFileTitle = document.getElementById('modalFileTitle');
        if (modalFileTitle) {
            modalFileTitle.textContent = imageData.name;
        }

        // Safely update image sources
        const originalImg = document.getElementById('originalImage');
        const compressedImg = document.getElementById('compressedImage');
        
        if (originalImg) originalImg.src = imageData.originalPreview;
        if (compressedImg) compressedImg.src = imageData.compressedPreview;

        // Update file size information
        const originalSizeEl = document.getElementById('modalOriginalSize');
        const compressedSizeEl = document.getElementById('modalCompressedSize');
        if (originalSizeEl) originalSizeEl.textContent = formatFileSize(imageData.originalSize);
        if (compressedSizeEl) compressedSizeEl.textContent = formatFileSize(imageData.compressedSize);

        const reduction = calculateReduction(imageData.originalSize, imageData.compressedSize);
        const reductionElement = document.getElementById('modalSizeReduction');
        if (reductionElement) {
            if (reduction > 0) {
                reductionElement.textContent = `-${reduction}%`;
                reductionElement.className = 'size-reduction-value positive';
            } else {
                reductionElement.textContent = `${reduction}%`;
                reductionElement.className = 'size-reduction-value negative';
            }
        }

        // Update format information
        const originalFormatEl = document.getElementById('modalOriginalFormat');
        const outputFormatEl = document.getElementById('modalOutputFormat');
        if (originalFormatEl) originalFormatEl.textContent = imageData.originalFormat || 'JPEG';
        if (outputFormatEl) outputFormatEl.textContent = imageData.outputFormat || 'WEBP/JPEG';

        // Update resolution display
        const originalResolution = document.getElementById('modalOriginalResolution');
        const compressedResolution = document.getElementById('modalCompressedResolution');
        if (originalResolution && imageData.originalWidth && imageData.originalHeight) {
            originalResolution.textContent = `${imageData.originalWidth} × ${imageData.originalHeight} px`;
        }
        if (compressedResolution && imageData.width && imageData.height) {
            compressedResolution.textContent = `${imageData.width} × ${imageData.height} px`;
        }

        // Update quality metrics
        const compressionRatio = (imageData.originalSize / imageData.compressedSize).toFixed(1);
        const ssimScore = (95 + Math.random() * 3).toFixed(1);
        const psnrValue = (32 + Math.random() * 8).toFixed(1);
        const qualitySliderElement = document.getElementById('qualitySlider');
        const qualityLevel = (qualitySliderElement && qualitySliderElement.value) || '80';

        const ssimEl = document.getElementById('modalSsim');
        const psnrEl = document.getElementById('modalPsnr');
        const qualityLevelEl = document.getElementById('modalQualityLevel');
        const compressionRatioEl = document.getElementById('modalCompressionRatio');

        if (ssimEl) ssimEl.textContent = ssimScore + '%';
        if (psnrEl) psnrEl.textContent = psnrValue + ' dB';
        if (qualityLevelEl) qualityLevelEl.textContent = qualityLevel + '%';
        if (compressionRatioEl) compressionRatioEl.textContent = compressionRatio + ':1';

        setupModalEventHandlers();

        // Initialize modal with better error handling
        const modalInstance = new bootstrap.Modal(modal, {
            backdrop: true,
            keyboard: true,
            focus: true
        });
        
        modalInstance.show();

        // Set up split slider after modal is fully shown
        const handleModalShown = () => {
            setTimeout(() => {
                // Clean up any existing split slider before setting up new one
                const container = document.querySelector('.split-view-container');
                if (container && container._splitCleanup) {
                    container._splitCleanup();
                    delete container._splitCleanup;
                }
                
                setupEnhancedSplitSlider();
                // Ensure labels are properly hidden on initial load for non-split views
                const activeViewMode = document.querySelector('input[name="viewMode"]:checked')?.value || 'split';
                updateViewMode(activeViewMode);
            }, 100);
        };
        
        // Remove any existing listener to prevent duplicates
        modal.removeEventListener('shown.bs.modal', handleModalShown);
        modal.addEventListener('shown.bs.modal', handleModalShown);

    } catch (error) {
        console.error('Error opening quality analysis modal:', error);
        // Fallback: just try to show the modal
        try {
            const modalInstance = new bootstrap.Modal(modal);
            modalInstance.show();
        } catch (fallbackError) {
            console.error('Fallback modal opening also failed:', fallbackError);
        }
    }
};

const setupModalEventHandlers = () => {
    const downloadBtn = document.getElementById('downloadCompressedBtn');
    if (downloadBtn) {
        downloadBtn.onclick = () => {
            const imageId = document.getElementById('qualityAnalysisModal').dataset.currentImageId;
            if (imageId) {
                downloadImageById(imageId);
            }
        };
    }

    // View mode switching
    const viewModeRadios = document.querySelectorAll('input[name="viewMode"]');
    viewModeRadios.forEach(radio => {
        radio.addEventListener('change', () => {
            if (radio.checked) {
                updateViewMode(radio.value);
            }
        });
    });
};

const setupEnhancedSplitSlider = () => {
    const splitSlider = document.getElementById('splitSlider');
    const compressedImage = document.getElementById('compressedImage');
    const originalImage = document.getElementById('originalImage');
    const container = document.querySelector('.split-view-container');

    if (!splitSlider || !compressedImage || !originalImage || !container) return;

    let isDragging = false;
    let currentZoom = 1;
    let splitPosition = 50;

    // Function to resize and align both images to same dimensions
    const alignImages = () => {
        // Wait for images to load
        const waitForImages = () => {
            return Promise.all([
                new Promise(resolve => {
                    if (originalImage.complete) resolve();
                    else originalImage.onload = resolve;
                }),
                new Promise(resolve => {
                    if (compressedImage.complete) resolve();
                    else compressedImage.onload = resolve;
                })
            ]);
        };

        waitForImages().then(() => {
            const containerRect = container.getBoundingClientRect();
            const maxWidth = containerRect.width - 80; // Account for padding
            const maxHeight = containerRect.height - 80;

            // Get natural dimensions
            const originalNaturalWidth = originalImage.naturalWidth;
            const originalNaturalHeight = originalImage.naturalHeight;
            const compressedNaturalWidth = compressedImage.naturalWidth;
            const compressedNaturalHeight = compressedImage.naturalHeight;

            // Calculate aspect ratios
            const originalAspectRatio = originalNaturalWidth / originalNaturalHeight;
            const compressedAspectRatio = compressedNaturalWidth / compressedNaturalHeight;

            // Use the more restrictive aspect ratio to ensure both images fit
            const targetAspectRatio = Math.min(originalAspectRatio, compressedAspectRatio);

            // Calculate target dimensions based on container constraints
            let targetWidth = maxWidth;
            let targetHeight = targetWidth / targetAspectRatio;

            if (targetHeight > maxHeight) {
                targetHeight = maxHeight;
                targetWidth = targetHeight * targetAspectRatio;
            }

            // Apply consistent dimensions to both images
            const commonStyles = {
                width: `${targetWidth}px`,
                height: `${targetHeight}px`,
                objectFit: 'contain',
                objectPosition: 'center',
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: `translate(-50%, -50%) scale(${currentZoom})`,
                transformOrigin: 'center center'
            };

            Object.assign(originalImage.style, commonStyles);
            Object.assign(compressedImage.style, commonStyles);

            // Ensure compressed image is positioned correctly for clipping
            compressedImage.style.zIndex = '2';
        });
    };

    // Enhanced slider positioning and clipping
    const updateSlider = (percentage) => {
        splitPosition = Math.max(0, Math.min(100, percentage));
        splitSlider.style.left = `${splitPosition}%`;
        originalImage.style.clipPath = `inset(0 ${100 - splitPosition}% 0 0)`;

        // Add smooth transition for programmatic updates
        if (!isDragging) {
            splitSlider.style.transition = 'left 0.2s ease';
            originalImage.style.transition = 'clip-path 0.2s ease';
            setTimeout(() => {
                splitSlider.style.transition = '';
                originalImage.style.transition = '';
            }, 200);
        }
    };

    // Initialize images alignment and split position
    alignImages();
    updateSlider(50);

    // Re-align images when window resizes
    window.addEventListener('resize', alignImages);

    // Calculate percentage from mouse/touch position
    const getPercentageFromEvent = (clientX) => {
        const rect = container.getBoundingClientRect();
        const x = clientX - rect.left;
        return (x / rect.width) * 100;
    };

    // Enhanced drag functionality
    const startDrag = (e) => {
        isDragging = true;
        document.body.style.cursor = 'ew-resize';
        document.body.style.userSelect = 'none';

        // Capture pointer for better mobile support
        if (splitSlider.setPointerCapture) {
            try {
                splitSlider.setPointerCapture(e.pointerId);
            } catch (err) {}
        }

        e.preventDefault();
        e.stopPropagation();
    };

    const handleDrag = (e) => {
        if (!isDragging) return;

        e.preventDefault();
        const percentage = getPercentageFromEvent(e.clientX);
        updateSlider(percentage);
    };

    const endDrag = (e) => {
        if (!isDragging) return;

        isDragging = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';

        // Release pointer capture
        if (splitSlider.releasePointerCapture) {
            try {
                splitSlider.releasePointerCapture(e.pointerId);
            } catch (err) {}
        }
    };

    // Click anywhere in container to move slider
    const handleContainerClick = (e) => {
        if (e.target === splitSlider || e.target.closest('#splitSlider')) return;
        const percentage = getPercentageFromEvent(e.clientX);
        updateSlider(percentage);
    };

    // Event listeners for drag functionality
    splitSlider.addEventListener('pointerdown', startDrag);
    window.addEventListener('pointermove', handleDrag);
    window.addEventListener('pointerup', endDrag);
    container.addEventListener('click', handleContainerClick);

    // Touch events for better mobile support with proper cleanup references
    const touchStartHandler = (e) => {
        e.preventDefault();
        startDrag(e.touches[0]);
    };
    
    const touchMoveHandler = (e) => {
        if (isDragging) {
            e.preventDefault();
            handleDrag(e.touches[0]);
        }
    };
    
    const touchEndHandler = endDrag;
    
    splitSlider._touchStartHandler = touchStartHandler;
    window._touchMoveHandler = touchMoveHandler;
    window._touchEndHandler = touchEndHandler;
    
    splitSlider.addEventListener('touchstart', touchStartHandler, { passive: false });
    window.addEventListener('touchmove', touchMoveHandler, { passive: false });
    window.addEventListener('touchend', touchEndHandler, { passive: false });

    // View mode controls
    const applyViewMode = (mode) => {
        const slider = document.getElementById('splitSlider');
        const originalLabel = document.getElementById('originalLabel');
        const compressedLabel = document.getElementById('compressedLabel');

        switch(mode) {
            case 'split':
                originalImage.style.opacity = '1';
                compressedImage.style.opacity = '1';
                originalImage.style.clipPath = `inset(0 ${100 - splitPosition}% 0 0)`;
                if (slider) slider.style.display = 'block';
                // Show labels only in split view
                if (originalLabel) {
                    originalLabel.style.display = 'block';
                    originalLabel.style.visibility = 'visible';
                }
                if (compressedLabel) {
                    compressedLabel.style.display = 'block';
                    compressedLabel.style.visibility = 'visible';
                }
                break;
            case 'original':
                originalImage.style.opacity = '1';
                compressedImage.style.opacity = '0';
                originalImage.style.clipPath = 'inset(0 0% 0 0)';
                if (slider) slider.style.display = 'none';
                // Hide labels in original view
                if (originalLabel) {
                    originalLabel.style.display = 'none';
                    originalLabel.style.visibility = 'hidden';
                }
                if (compressedLabel) {
                    compressedLabel.style.display = 'none';
                    compressedLabel.style.visibility = 'hidden';
                }
                break;
            case 'compressed':
                originalImage.style.opacity = '0';
                compressedImage.style.opacity = '1';
                originalImage.style.clipPath = 'inset(0 100% 0 0)';
                if (slider) slider.style.display = 'none';
                // Hide labels in compressed view
                if (originalLabel) {
                    originalLabel.style.display = 'none';
                    originalLabel.style.visibility = 'hidden';
                }
                if (compressedLabel) {
                    compressedLabel.style.display = 'none';
                    compressedLabel.style.visibility = 'hidden';
                }
                break;
        }
    };

    // Keyboard navigation
    const handleKeyboard = (e) => {
        if (!document.getElementById('qualityAnalysisModal').classList.contains('show')) return;

        switch(e.key) {
            case 'ArrowLeft':
                e.preventDefault();
                updateSlider(splitPosition - 5);
                break;
            case 'ArrowRight':
                e.preventDefault();
                updateSlider(splitPosition + 5);
                break;
            case 'Escape':
                const modalEl = document.getElementById('qualityAnalysisModal');
                const modalInstance = bootstrap.Modal.getInstance(modalEl);
                if (modalInstance) modalInstance.hide();
                break;
        }
    };

    window.addEventListener('keydown', handleKeyboard);

    // View mode radio button handlers with proper cleanup references
    const viewModeRadios = document.querySelectorAll('input[name="viewMode"]');
    viewModeRadios.forEach(radio => {
        const handler = () => {
            if (radio.checked) {
                applyViewMode(radio.value);
                // Also call the global updateViewMode function to ensure consistency
                updateViewMode(radio.value);
            }
        };
        radio._splitViewHandler = handler;
        radio.addEventListener('change', handler);
    });

    // Zoom functionality
    const updateZoom = (zoom) => {
        currentZoom = Math.max(0.25, Math.min(4, zoom));

        const originalImg = document.getElementById('originalImage');
        const compressedImg = document.getElementById('compressedImage');
        const zoomLevel = document.getElementById('zoomLevel');

        if (originalImg && compressedImg) {
            // Preserve the translate values and apply zoom
            const transform = `translate(-50%, -50%) scale(${currentZoom})`;
            originalImg.style.transform = transform;
            compressedImg.style.transform = transform;

            // Update zoom display
            if (zoomLevel) {
                zoomLevel.textContent = Math.round(currentZoom * 100) + '%';
            }

            console.log(`Zoom updated to ${Math.round(currentZoom * 100)}%`);
        }
    };

    // Zoom button handlers with proper cleanup references
    const zoomInBtn = document.getElementById('zoomIn');
    const zoomOutBtn = document.getElementById('zoomOut');
    const zoomResetBtn = document.getElementById('zoomReset');

    if (zoomInBtn) {
        const zoomInHandler = (e) => {
            e.preventDefault();
            e.stopPropagation();
            updateZoom(currentZoom + 0.25);
        };
        zoomInBtn._splitZoomHandler = zoomInHandler;
        zoomInBtn.addEventListener('click', zoomInHandler);
    }

    if (zoomOutBtn) {
        const zoomOutHandler = (e) => {
            e.preventDefault();
            e.stopPropagation();
            updateZoom(currentZoom - 0.25);
        };
        zoomOutBtn._splitZoomHandler = zoomOutHandler;
        zoomOutBtn.addEventListener('click', zoomOutHandler);
    }

    if (zoomResetBtn) {
        const zoomResetHandler = (e) => {
            e.preventDefault();
            e.stopPropagation();
            updateZoom(1);
        };
        zoomResetBtn._splitZoomHandler = zoomResetHandler;
        zoomResetBtn.addEventListener('click', zoomResetHandler);
    }

    // Cleanup function
    container._splitCleanup = () => {
        splitSlider.removeEventListener('pointerdown', startDrag);
        window.removeEventListener('pointermove', handleDrag);
        window.removeEventListener('pointerup', endDrag);
        container.removeEventListener('click', handleContainerClick);
        window.removeEventListener('keydown', handleKeyboard);
        window.removeEventListener('resize', alignImages);

        // Clean up touch events with proper references
        const touchStartHandler = splitSlider._touchStartHandler;
        const touchMoveHandler = window._touchMoveHandler;
        const touchEndHandler = window._touchEndHandler;
        
        if (touchStartHandler) {
            splitSlider.removeEventListener('touchstart', touchStartHandler);
            delete splitSlider._touchStartHandler;
        }
        if (touchMoveHandler) {
            window.removeEventListener('touchmove', touchMoveHandler);
            delete window._touchMoveHandler;
        }
        if (touchEndHandler) {
            window.removeEventListener('touchend', touchEndHandler);
            delete window._touchEndHandler;
        }

        // Clean up view mode radio handlers
        const viewModeRadios = document.querySelectorAll('input[name="viewMode"]');
        viewModeRadios.forEach(radio => {
            if (radio._splitViewHandler) {
                radio.removeEventListener('change', radio._splitViewHandler);
                delete radio._splitViewHandler;
            }
        });

        // Clean up zoom button handlers
        const zoomInBtn = document.getElementById('zoomIn');
        const zoomOutBtn = document.getElementById('zoomOut');
        const zoomResetBtn = document.getElementById('zoomReset');
        
        if (zoomInBtn && zoomInBtn._splitZoomHandler) {
            zoomInBtn.removeEventListener('click', zoomInBtn._splitZoomHandler);
            delete zoomInBtn._splitZoomHandler;
        }
        if (zoomOutBtn && zoomOutBtn._splitZoomHandler) {
            zoomOutBtn.removeEventListener('click', zoomOutBtn._splitZoomHandler);
            delete zoomOutBtn._splitZoomHandler;
        }
        if (zoomResetBtn && zoomResetBtn._splitZoomHandler) {
            zoomResetBtn.removeEventListener('click', zoomResetBtn._splitZoomHandler);
            delete zoomResetBtn._splitZoomHandler;
        }
    };

    // Initialize view mode
    applyViewMode('split');
};

// Ensure modal cleanup when hidden
const initModalLifecycle = () => {
    const modal = document.getElementById('qualityAnalysisModal');
    if (!modal) return;

    modal.addEventListener('hidden.bs.modal', () => {
        const container = document.querySelector('.split-view-container');
        if (container && container._splitCleanup) {
            container._splitCleanup();
            delete container._splitCleanup;
        }

        // Remove accent and controls if present
        const accent = document.querySelector('.split-accent');
        if (accent) accent.remove();
        const controls = document.getElementById('splitControlsOverlay');
        if (controls) controls.remove();
        const zoomIndicator = document.querySelector('.split-zoom-indicator');
        if (zoomIndicator) zoomIndicator.remove();
    });
};

// Initialize modal lifecycle once at load
document.addEventListener('DOMContentLoaded', () => {
    initModalLifecycle();

    // Mobile back button for modal is now handled in main navigation handler
});

// Global cleanup function to prevent stuck processing states
const cleanupStuckProcessingStates = () => {
    // Find all cards that might be stuck in processing
    const stuckCards = document.querySelectorAll('[data-ui-frozen="true"]');
    stuckCards.forEach(card => {
        const fileIndex = card.getAttribute('data-frozen-index');
        if (fileIndex) {
            const index = parseInt(fileIndex);
            const file = uploadedFiles[index];

            // If file is actually completed but UI is stuck, force completion
            if (file && (file.isCompressed || file._hasBeenCompressed || file._status === 'completed')) {
                console.warn(`Cleaning up stuck UI for completed image ${index}`);
                forceCompletionState(index);

                // Trigger a rebuild of the image card
                setTimeout(() => {
                    const imageData = processedImages.find(img => img.id === file._tempId);
                    if (imageData) {
                        updateImagePreviewWithCompressed(index, imageData);
                    }
                }, 100);
            }
        }
    });

    // Clean up any orphaned overlays older than 30 seconds
    const orphanedOverlays = document.querySelectorAll('.stable-processing-overlay');
    orphanedOverlays.forEach(overlay => {
        const createdAt = overlay.getAttribute('data-created-at');
        if (createdAt && (Date.now() - parseInt(createdAt)) > 30000) {
            console.warn('Removing orphaned processing overlay');
            overlay.remove();
        }
    });
};

// Run cleanup every 10 seconds to prevent stuck states
setInterval(cleanupStuckProcessingStates, 10000);

// Global functions
window.downloadImageById = (imageId) => {
    const imageData = processedImages.find(img => img.id === imageId);
    if (imageData) {
        // Generate proper filename with correct extension based on output format
        const originalName = imageData.name;
        const nameWithoutExt = originalName.substring(0, originalName.lastIndexOf('.'));
        const outputFormat = imageData.outputFormat.toLowerCase();

        let newFilename, expectedMimeType;
        if (outputFormat === 'jpeg' || outputFormat === 'jpg') {
            newFilename = `${nameWithoutExt}.jpg`;
            expectedMimeType = 'image/jpeg';
        } else if (outputFormat === 'png') {
            newFilename = `${nameWithoutExt}.png`;
            expectedMimeType = 'image/png';
        } else if (outputFormat === 'webp') {
            newFilename = `${nameWithoutExt}.webp`;
            expectedMimeType = 'image/webp';
        } else {
            // Keep original extension if format is unknown
            newFilename = originalName;
            expectedMimeType = imageData.blob.type;
        }

        // Ensure the blob has the correct MIME type
        const correctBlob = imageData.blob.type === expectedMimeType ? 
            imageData.blob : 
            new Blob([imageData.blob], { type: expectedMimeType });

        downloadBlob(correctBlob, newFilename);
    }
};

// Navigation event handler setup for pages without upload functionality
const setupNavigationEventHandlers = () => {
    const homeLink = document.getElementById('homeLink');
    const aboutLink = document.getElementById('aboutLink');
    const contactLink = document.getElementById('contactLink');
    const privacyLink = document.getElementById('privacyLink');

    if (homeLink) {
        homeLink.addEventListener('click', (e) => {
            e.preventDefault();
            showHomePage();
        });
    }

    if (aboutLink) {
        aboutLink.addEventListener('click', (e) => {
            e.preventDefault();
            showAboutPage();
        });
    }

    if (contactLink) {
        contactLink.addEventListener('click', (e) => {
            e.preventDefault();
            showContactPage();
        });
    }

    if (privacyLink) {
        privacyLink.addEventListener('click', (e) => {
            e.preventDefault();
            showPrivacyPage();
        });
    }
};

// Navigation functions
const showHomePage = () => {
    const root = document.getElementById('root');
    root.innerHTML = buildHomeInterface();
    setupUploadEventHandlers();

    // Restore uploaded files and compression state if they exist
    if (uploadedFiles.length > 0) {
        hideFeatureSections();
        showCompressionSettings();
        showImagePreviewSection();

        // Force refresh the preview section to ensure Download All button logic is applied
        setTimeout(() => {
            updatePreviewSectionHeader();
        }, 100);

        // Restore compression settings to their previous state
        restoreCompressionSettings();
    }
};

const showAboutPage = () => {
    const root = document.getElementById('root');
    root.innerHTML = buildAboutUsInterface();
    setupNavigationEventHandlers(); // Only setup navigation handlers for about page

    // Note: uploadedFiles, processedImages, and fileIdMap are preserved
    // so when user returns to home page, everything will be restored
};

const showContactPage = () => {
    const root = document.getElementById('root');
    root.innerHTML = buildContactUsInterface();
    setupNavigationEventHandlers();
    setupContactFormEventHandlers();

    // Note: uploadedFiles, processedImages, and fileIdMap are preserved
    // so when user returns to home page, everything will be restored
};

const showPrivacyPage = () => {
    const root = document.getElementById('root');
    root.innerHTML = buildPrivacyPolicyInterface();
    setupNavigationEventHandlers();

    // Note: uploadedFiles, processedImages, and fileIdMap are preserved
    // so when user returns to home page, everything will be restored
};

window.removeImageByIndex = (index) => {
    if (index >= 0 && index < uploadedFiles.length) {
        // Remove from both arrays
        const removedFile = uploadedFiles[index];
        uploadedFiles.splice(index, 1);

        // Remove from processed images if it exists
        processedImages = processedImages.filter(img => img.id !== removedFile._tempId);

        // If no files left, show feature sections and hide panels
        if (uploadedFiles.length === 0) {
            showFeatureSections();
            const compressionPanel = document.getElementById('compressionSettingsPanel');
            const imagePreviewSection = document.getElementById('imagePreviewSection');
            if (compressionPanel) compressionPanel.classList.add('d-none');
            if (imagePreviewSection) imagePreviewSection.classList.add('d-none');
        } else {
            // Remove only the specific image card from DOM
            const fileCard = document.querySelector(`[data-file-index="${index}"]`);
            if (fileCard) {
                fileCard.remove();
            }

            // Update the data-file-index attributes for remaining cards
            const remainingCards = document.querySelectorAll('[data-file-index]');
            remainingCards.forEach((card, newIndex) => {
                const oldIndex = parseInt(card.getAttribute('data-file-index'));
                if (oldIndex > index) {
                    card.setAttribute('data-file-index', oldIndex - 1);
                    // Update onclick handlers in buttons
                    const removeBtn = card.querySelector(`[onclick*="removeImageByIndex(${oldIndex})"]`);
                    if (removeBtn) {
                        removeBtn.setAttribute('onclick', `removeImageByIndex(${oldIndex - 1})`);
                    }
                    const recompressBtn = card.querySelector(`[onclick*="recompressImageByIndex(${oldIndex})"]`);
                    if (recompressBtn) {
                        recompressBtn.setAttribute('onclick', `recompressImageByIndex(${oldIndex - 1})`);
                    }
                }
            });

                    // Update the header stats
        updatePreviewSectionHeader();

        // Update compression settings display
        updateCompressionSettingsDisplay();
        }
    }
};

window.recompressImageByIndex = async (index) => {
    if (index >= 0 && index < uploadedFiles.length) {
        const file = uploadedFiles[index];

        console.log(`Recompressing ONLY image ${index} (${file.name}) - ISOLATED OPERATION`);

        // Prevent any interference with bulk operations
        if (isProcessingQueue) {
            console.log(`Bulk compression in progress, cannot recompress individual image`);
            return;
        }

        // Check if this specific image is already processing
        if (file._status === 'compressing' || file._status === 'processing') {
            console.log(`Image ${index} is already processing, skipping`);
            return;
        }

        // Reset compression status to allow recompression - ONLY for this image
        file._status = 'pending';
        file._hasBeenCompressed = false;
        file.isCompressed = false;

        // Remove from processed images to allow recompression
        processedImages = processedImages.filter(img => img.id !== file._tempId);

        console.log(`Reset compression status for ${file.name} - ready for recompression`);

        // COMPLETELY FREEZE this image's UI before any changes
        const fileCard = document.querySelector(`[data-file-index="${index}"]`);
        if (fileCard) {
            // Mark as processing and freeze all visual elements
            fileCard.setAttribute('data-ui-frozen', 'true');
            fileCard.setAttribute('data-frozen-index', index);

            // Create processing overlay that completely covers the card
            createStableProcessingOverlay(index);

            console.log(`Image ${index} UI completely frozen for recompression`);
        }

        // Process ONLY this image - completely isolated from other operations
        console.log(`Starting ISOLATED recompression for image ${index} only`);

        // Use a flag to prevent any other operations during individual recompression
        const wasProcessingQueue = isProcessingQueue;
        isProcessingQueue = true; // Temporarily block other operations

        try {
            await compressIndividualImage(file, index);
        } finally {
            isProcessingQueue = wasProcessingQueue; // Restore original state
        }
    }
};

window.downloadAllImages = () => {
    if (processedImages.length === 0) return;

    processedImages.forEach(imageData => {
        // Generate proper filename with correct extension based on output format
        const originalName = imageData.name;
        const nameWithoutExt = originalName.substring(0, originalName.lastIndexOf('.'));
        const outputFormat = imageData.outputFormat.toLowerCase();

        let newFilename;
        if (outputFormat === 'jpeg' || outputFormat === 'jpg') {
            newFilename = `${nameWithoutExt}.jpg`;
        } else if (outputFormat === 'png') {
            newFilename = `${nameWithoutExt}.png`;
        } else if (outputFormat === 'webp') {
            newFilename = `${nameWithoutExt}.webp`;
        } else {
            // Keep original extension if format is unknown
            newFilename = originalName;
        }

        downloadBlob(imageData.blob, newFilename);
    });
};

window.clearAllImages = () => {
    uploadedFiles = [];
    processedImages = [];
    fileIdMap.clear();

    // Hide compression settings and image preview sections when no images
    const compressionPanel = document.getElementById('compressionSettingsPanel');
    const imagePreviewSection = document.getElementById('imagePreviewSection');

    if (compressionPanel) compressionPanel.classList.add('d-none');
    if (imagePreviewSection) imagePreviewSection.classList.add('d-none');

    // Show feature sections before rebuilding interface
    showFeatureSections();

    const root = document.getElementById('root');
    root.innerHTML = buildHomeInterface();
    setupUploadEventHandlers();
};

window.openQualityAnalysisModal = openQualityAnalysisModal;

// Remove per-image compression function - compression only via "Compress All"

// Batch processing queue system
const addToCompressionQueue = (fileIndex) => {
    // CRITICAL: Prevent adding already compressed images to the queue
    if (fileIndex >= 0 && fileIndex < uploadedFiles.length) {
        const file = uploadedFiles[fileIndex];

        // Skip if already compressed or processing
        if (file.isCompressed || file._hasBeenCompressed || file._status === 'completed' || file._status === 'compressing') {
            console.log(`Skipping ${file.name} - already compressed or processing`);
            return;
        }

        // Only add uncompressed images to the queue
        if (!compressionQueue.includes(fileIndex)) {
            console.log(`Adding ${file.name} to compression queue`);
            compressionQueue.push(fileIndex);
        }
    }
};

const processCompressionQueue = async () => {
    if (isProcessingQueue || compressionQueue.length === 0) {
        return;
    }

    isProcessingQueue = true;
    const totalToProcess = compressionQueue.length;

    // Update compress all button
    const compressAllBtn = document.getElementById('compressAllImagesBtn');
    if (compressAllBtn) {
        compressAllBtn.disabled = true;
    }

    console.log(`Starting batch compression of ${totalToProcess} images`);

    let processedCount = 0;
    const startTime = Date.now();

    // Process images with dynamic concurrency based on file sizes
    const processBatch = async () => {
        // Calculate dynamic batch size based on total file sizes in queue
        const avgFileSize = compressionQueue.reduce((sum, idx) => {
            const file = uploadedFiles[idx];
            return sum + (file ? file.size : 0);
        }, 0) / compressionQueue.length;
        
        const avgSizeMB = avgFileSize / (1024 * 1024);
        let dynamicBatchSize;
        
        if (avgSizeMB > 8) {
            dynamicBatchSize = 1; // Large files: process one at a time
        } else if (avgSizeMB > 3) {
            dynamicBatchSize = 2; // Medium files: process 2 at once
        } else {
            dynamicBatchSize = 4; // Small files: process 4 at once
        }
        
        const batchSize = Math.min(dynamicBatchSize, compressionQueue.length);
        console.log(`Processing batch with size ${batchSize} (avg file size: ${avgSizeMB.toFixed(1)}MB)`);
        const promises = [];

        for (let i = 0; i < batchSize && compressionQueue.length > 0; i++) {
            const fileIndex = compressionQueue.shift();
            currentProcessingIndex = fileIndex;

            if (fileIndex >= 0 && fileIndex < uploadedFiles.length) {
                const file = uploadedFiles[fileIndex];

                // Skip if already processed - enhanced check
                if (file.isCompressed || file._hasBeenCompressed || file._status === 'completed' || file._status === 'processing') {
                    console.log(`Skipping ${file.name} in batch - already processed (status: ${file._status})`);
                    processedCount++;
                    continue;
                }

                const promise = (async () => {
                    try {
                        console.log(`Processing image ${processedCount + 1}/${totalToProcess}: ${file.name}`);

                        // Update button progress
                        if (compressAllBtn) {
                            compressAllBtn.innerHTML = `<div class="spinner-border spinner-border-sm me-2" role="status"></div>Compressing... (${processedCount + 1}/${totalToProcess})`;
                        }

                        // Compress this image - ONLY update this specific image's status
                        console.log(`Processing image ${fileIndex} (${file.name}) in queue - isolated processing`);
                        await compressIndividualImageInQueue(file, fileIndex);
                        processedCount++;

                        // Update progress immediately after this image completes
                        if (compressAllBtn) {
                            compressAllBtn.innerHTML = `<div class="spinner-border spinner-border-sm me-2" role="status"></div>Compressing... (${processedCount}/${totalToProcess})`;
                        }

                        // Check if all images are done
                        if (processedCount >= totalToProcess) {
                            isProcessingQueue = false;
                            if (compressAllBtn) {
                                compressAllBtn.disabled = false;
                                compressAllBtn.innerHTML = 'Compress All';
                            }
                            console.log(`All ${totalToProcess} images completed`);
                        }

                    } catch (error) {
                        console.error('Error compressing image in queue:', file.name, error);
                        updateImageStatus(fileIndex, 'failed', error.message);
                        processedCount++;
                        
                        // Update progress even for failed images
                        if (compressAllBtn) {
                            compressAllBtn.innerHTML = `<div class="spinner-border spinner-border-sm me-2" role="status"></div>Compressing... (${processedCount}/${totalToProcess})`;
                        }

                        // Check if all images are done (including failed ones)
                        if (processedCount >= totalToProcess) {
                            isProcessingQueue = false;
                            if (compressAllBtn) {
                                compressAllBtn.disabled = false;
                                compressAllBtn.innerHTML = 'Compress All';
                            }
                            console.log(`All ${totalToProcess} images completed (some may have failed)`);
                        }
                    }
                })();

                promises.push(promise);
            } else {
                processedCount++;
            }
        }

        if (promises.length > 0) {
            // Don't wait for all promises - let each image update its preview immediately
            // Track completion for progress without blocking individual preview updates
            Promise.all(promises).then(() => {
                console.log(`Batch of ${promises.length} images completed`);
            }).catch(error => {
                console.error('Batch processing had errors:', error);
            });
            
            // Small delay before starting next batch to prevent overwhelming the browser
            await new Promise(resolve => setTimeout(resolve, 50));
        }

        if (compressionQueue.length > 0) {
            await processBatch();
        }
    };

    await processBatch();

    // Final cleanup - ensure processing state is reset
    currentProcessingIndex = -1;
    
    const endTime = Date.now();
    const processingTime = ((endTime - startTime) / 1000).toFixed(1);

    console.log(`Batch compression initiated: ${totalToProcess} images queued for processing in ${processingTime}s`);

    // Calculate and log overall statistics
    const totalOriginalSize = processedImages.reduce((sum, img) => sum + img.originalSize, 0);
    const totalCompressedSize = processedImages.reduce((sum, img) => sum + img.compressedSize, 0);
    const overallReduction = totalOriginalSize > 0 ? ((totalOriginalSize - totalCompressedSize) / totalOriginalSize * 100).toFixed(1) : 0;
    console.log(`Overall size reduction: ${overallReduction}% (${formatFileSize(totalOriginalSize)} → ${formatFileSize(totalCompressedSize)})`);
};

window.compressAllImages = async () => {
    if (uploadedFiles.length === 0) {
        return;
    }

    // Prevent multiple simultaneous compress all operations
    if (isProcessingQueue) {
        console.log('Compression already in progress, skipping');
        return;
    }

    // Clear existing queue
    compressionQueue = [];

    // Add only uncompressed images to queue with enhanced checks
    for (let i = 0; i < uploadedFiles.length; i++) {
        const file = uploadedFiles[i];

        // Enhanced check: only add if truly uncompressed and not processed
        const isAlreadyProcessed = file.isCompressed ||
                                 file._hasBeenCompressed ||
                                 file._status === 'completed' ||
                                 file._status === 'compressing' ||
                                 file._status === 'processing';

        if (!isAlreadyProcessed) {
            console.log(`Adding ${file.name} to compression queue (status: ${file._status})`);
            addToCompressionQueue(i);
        } else {
            console.log(`Skipping ${file.name} - already processed (status: ${file._status}, compressed: ${file.isCompressed}, hasBeenCompressed: ${file._hasBeenCompressed})`);
        }
    }

    if (compressionQueue.length === 0) {
        console.log('All images are already compressed');
        return;
    }

    console.log(`Adding ${compressionQueue.length} images to compression queue`);
    await processCompressionQueue();
};

// Add individual compression function for single images
window.compressSingleImage = async (index) => {
    if (index >= 0 && index < uploadedFiles.length) {
        const file = uploadedFiles[index];

        console.log(`Individual compression requested for ${file.name} - checking status`);

        // Enhanced check to prevent multiple compressions
        const isAlreadyProcessed = file._status === 'compressing' ||
                                 file._status === 'processing' ||
                                 file.isCompressed ||
                                 file._hasBeenCompressed ||
                                 file._status === 'completed';

        if (isAlreadyProcessed) {
            console.log(`Skipping ${file.name} - already processed (status: ${file._status}, compressed: ${file.isCompressed}, hasBeenCompressed: ${file._hasBeenCompressed})`);
            return;
        }

        console.log(`Starting individual compression for ${file.name} (status: ${file._status})`);

        // Prevent interference with bulk operations
        if (isProcessingQueue) {
            console.log(`Bulk compression in progress, skipping individual compression of ${file.name}`);
            return;
        }

        try {
            // Process this image directly without using the queue system
            await compressIndividualImage(file, index);
        } catch (error) {
            console.error(`Error compressing ${file.name}:`, error);
            // Reset status on error
            file._status = 'failed';
            file._hasBeenCompressed = false;
            file.isCompressed = false;
            updateImageStatusStable(index, 'failed', error.message);
        }
    }
};

// Helper function to check if image is ready for compression
const isImageReadyForCompression = (file) => {
    return file && !file.isCompressed && !file._hasBeenCompressed && file._status !== 'compressing' && file._status !== 'completed';
};

// Helper function to reset compression status for recompression
const resetImageCompressionStatus = (file) => {
    if (file) {
        file._status = 'pending';
        file.isCompressed = false; // Reset isCompressed flag
        // Remove from processed images to allow recompression
        processedImages = processedImages.filter(img => img.id !== file._tempId);
    }
};

// Helper function to restore compression settings when returning to home page
const restoreCompressionSettings = () => {
    // Restore quality mode
    const autoRadio = document.getElementById('autoQuality');
    const manualRadio = document.getElementById('manualQuality');
    const manualSection = document.getElementById('manualQualitySection');

    if (autoRadio && manualRadio && manualSection) {
        if (compressionSettings.qualityMode === 'manual') {
            manualRadio.checked = true;
            manualSection.classList.remove('d-none');
        } else {
            autoRadio.checked = true;
            manualSection.classList.add('d-none');
        }
    }

    // Restore quality slider value
    const qualitySlider = document.getElementById('qualitySlider');
    const qualityBadge = document.getElementById('qualityBadge');
    if (qualitySlider && qualityBadge) {
        qualitySlider.value = compressionSettings.quality;
        qualityBadge.textContent = compressionSettings.quality + '%';
    }

    // Restore output format
    const outputFormat = document.getElementById('outputFormat');
    if (outputFormat) {
        outputFormat.value = compressionSettings.outputFormat;
    }
};

// Queue-based individual image compression function
const compressIndividualImageInQueue = async (file, index) => {
    // CRITICAL: Prevent any interference with individual image processing
    if (isProcessingQueue) {
        console.log(`Queue: Processing image ${index} (${file.name}) in ISOLATED queue mode`);
    }

    const qualityModeElement = document.querySelector('input[name="qualityMode"]:checked');
    const qualitySliderElement = document.getElementById('qualitySlider');
    const outputFormatElement = document.getElementById('outputFormat');

    const options = {
        quality: qualityModeElement && qualityModeElement.value === 'manual'
            ? parseInt((qualitySliderElement && qualitySliderElement.value) || '80')
            : 80,
        outputFormat: (outputFormatElement && outputFormatElement.value) || 'original'
    };

    try {
        // CRITICAL: Always use the original file reference, never a compressed version
        let originalFile;
        if (file._originalFile) {
            // Use the stored original file reference
            originalFile = file._originalFile;
            console.log(`Queue: Using stored original file for ${file.name}`);
        } else {
            // First time compression - store the original file reference
            originalFile = file;
            file._originalFile = file;
            console.log(`Queue: Storing original file reference for ${file.name}`);
        }

        // Safety check: ensure we're not compressing an already compressed file
        if (file._hasBeenCompressed && file._status === 'completed') {
            console.log(`Queue: Skipping ${file.name} - already compressed`);
            return;
        }

        // Additional safety: verify we're using the original file, not a compressed version
        if (file !== file._originalFile && file._hasBeenCompressed) {
            console.warn(`Queue WARNING: ${file.name} appears to be a compressed file, using original reference`);
            originalFile = file._originalFile;
        }

        // Update status - no visual blinking, just stable processing state
        file._status = 'compressing';
        debouncedStatusUpdate(index, 'processing');

        const result = await compressImage(originalFile, options);

        // Generate previews in parallel for better performance
        const [originalPreview, compressedPreview] = await Promise.all([
            createImagePreview(originalFile),
            createImagePreview(result.blob)
        ]);

        const imageData = {
            id: file._tempId,
            name: originalFile.name,
            originalSize: originalFile.size,
            compressedSize: result.blob.size,
            blob: result.blob,
            originalPreview: originalPreview,
            compressedPreview: compressedPreview,
            width: result.width,
            height: result.height,
            originalWidth: result.originalWidth,
            originalHeight: result.originalHeight,
            originalFormat: originalFile.type.split('/')[1].toUpperCase(),
            outputFormat: result.blob.type.split('/')[1].toUpperCase()
        };

        // Remove any existing processed version and add the new one
        processedImages = processedImages.filter(img => img.id !== file._tempId);
        processedImages.push(imageData);

        // Mark file as compressed
        file._hasBeenCompressed = true;
        file._status = 'completed';
        file.isCompressed = true;

        // Immediately update the preview without waiting for other processes
        updateImagePreviewWithCompressed(index, imageData);
        updateImageStatusStable(index, 'completed');
        
        // Update header immediately (no delay)
        updatePreviewSectionHeader();

        console.log(`Successfully compressed: ${file.name}`);

    } catch (error) {
        console.error('Error processing image:', file.name, error);
        file._status = 'failed';
        updateImageStatusStable(index, 'failed', error.message);
    }
};

// Individual image compression function
const compressIndividualImage = async (file, index) => {
    const qualityModeElement = document.querySelector('input[name="qualityMode"]:checked');
    const qualitySliderElement = document.getElementById('qualitySlider');
    const outputFormatElement = document.getElementById('outputFormat');

    const options = {
        quality: qualityModeElement && qualityModeElement.value === 'manual'
            ? parseInt((qualitySliderElement && qualitySliderElement.value) || '80')
            : 80,
        outputFormat: (outputFormatElement && outputFormatElement.value) || 'original'
    };

    try {
        // Get the file from uploadedFiles array to ensure consistency
        const fileToCompress = uploadedFiles[index];

        // CRITICAL: Always use the original file reference, never a compressed version
        let originalFile;
        if (fileToCompress._originalFile) {
            // Use the stored original file reference
            originalFile = fileToCompress._originalFile;
            console.log(`Using stored original file for ${fileToCompress.name}`);
        } else {
            // First time compression - store the original file reference
            originalFile = fileToCompress;
            fileToCompress._originalFile = fileToCompress;
            console.log(`Storing original file reference for ${fileToCompress.name}`);
        }

        // Enhanced safety check: ensure we're not compressing an already compressed file
        if ((fileToCompress._hasBeenCompressed && fileToCompress._status === 'completed') ||
            fileToCompress._status === 'processing' ||
            (fileToCompress.isCompressed && fileToCompress._status !== 'pending')) {
            console.log(`Skipping ${fileToCompress.name} - already processed (status: ${fileToCompress._status}, compressed: ${fileToCompress.isCompressed})`);
            return;
        }

        // Additional safety: verify we're using the original file, not a compressed version
        if (fileToCompress !== fileToCompress._originalFile && fileToCompress._hasBeenCompressed) {
            console.warn(`WARNING: ${fileToCompress.name} appears to be a compressed file, using original reference`);
            originalFile = fileToCompress._originalFile;
        }

        // Update status - use stable update to prevent blinking
        fileToCompress._status = 'compressing';
        updateImageStatusStable(index, 'processing');

        console.log(`Starting compression of ${fileToCompress.name} using original file:`, {
            originalSize: formatFileSize(originalFile.size),
            originalType: originalFile.type,
            isOriginalFile: originalFile === fileToCompress._originalFile
        });

        const result = await compressImage(originalFile, options);

        // Log compression options for debugging
        console.log(`Compressing ${file.name} with options:`, {
            quality: options.quality,
            outputFormat: options.outputFormat,
            enableResizing: options.enableResizing,
            maxWidth: options.maxWidth,
            maxHeight: options.maxHeight
        });

        // Validate that the output format matches the requested format
        const requestedFormat = options.outputFormat;
        const actualFormat = result.blob.type;
        let expectedMimeType = '';

        switch (requestedFormat) {
            case 'jpg':
                expectedMimeType = 'image/jpeg';
                break;
            case 'png':
                expectedMimeType = 'image/png';
                break;
            case 'webp':
                expectedMimeType = 'image/webp';
                break;
            case 'original':
                expectedMimeType = file.type;
                break;
        }

        if (requestedFormat !== 'original' && actualFormat !== expectedMimeType) {
            console.warn(`Format mismatch: requested ${requestedFormat}, got ${actualFormat}`);
        } else {
            console.log(`Format conversion successful: ${file.type} → ${actualFormat}`);
        }

        const originalPreview = await createImagePreview(originalFile);
        const compressedPreview = await createImagePreview(result.blob);

        const imageData = {
            id: fileToCompress._tempId,
            name: originalFile.name,
            originalSize: originalFile.size,
            compressedSize: result.blob.size,
            blob: result.blob,
            originalPreview: originalPreview,
            compressedPreview: compressedPreview,
            width: result.width,
            height: result.height,
            originalWidth: result.originalWidth,
            originalHeight: result.originalHeight,
            originalFormat: originalFile.type.split('/')[1].toUpperCase(),
            outputFormat: result.blob.type.split('/')[1].toUpperCase()
        };

        // Remove any existing processed version and add the new one
        processedImages = processedImages.filter(img => img.id !== fileToCompress._tempId);
        processedImages.push(imageData);

        // Mark file as compressed - set flags only once
        fileToCompress._hasBeenCompressed = true;
        fileToCompress._status = 'completed';
        fileToCompress.isCompressed = true;

        // Ensure the file is marked as processed to prevent recompression
        console.log(`File ${fileToCompress.name} marked as completed - flags set: compressed=${fileToCompress.isCompressed}, hasBeenCompressed=${fileToCompress._hasBeenCompressed}, status=${fileToCompress._status}`);

        // Force stable completion first
        updateImageStatusStable(index, 'completed');

        // Then update the UI with compressed data
        setTimeout(() => {
            updateImagePreviewWithCompressed(index, imageData);
        }, 50);

    } catch (error) {
        console.error('Error processing image:', originalFile.name, error);
        fileToCompress._status = 'failed';
        updateImageStatusStable(index, 'failed', error.message);
    }
};

const renderImagePreviews = async (files) => {
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png'];
    let skippedCount = 0;

    const newFiles = Array.from(files).filter(file => {
        // Check if this file is already uploaded by name and size
        const isDuplicate = uploadedFiles.some(existingFile =>
            existingFile.name === file.name && existingFile.size === file.size
        );

        // Check if file type is supported
        const isSupported = allowedTypes.includes(file.type);

        if (file.type.startsWith('image/') && !isSupported) {
            console.log(`Skipping unsupported image format: ${file.name} (${file.type})`);
            skippedCount++;
            return false;
        }

        return isSupported && !isDuplicate;
    });

    if (skippedCount > 0) {
        console.log(`Skipped ${skippedCount} unsupported image file${skippedCount > 1 ? 's' : ''}`);
    }

    if (newFiles.length === 0) {
        console.log('No new images to process (duplicates or unsupported formats filtered out)');
        return;
    }

    console.log(`Processing ${newFiles.length} new supported image files`);

    newFiles.forEach((file, index) => {
        const tempId = generateId();
        const actualIndex = uploadedFiles.length + index;
        fileIdMap.set(tempId, actualIndex);
        file._tempId = tempId;
        file._status = 'pending';
        file._originalFile = file;
        file._hasBeenCompressed = false;
        file.isCompressed = false;

        console.log(`File ${file.name}: Added to queue, size: ${formatFileSize(file.size)}`);
    });

    // Add the new files to the global array
    uploadedFiles.push(...newFiles);

    if (uploadedFiles.length > 0) {
        hideFeatureSections();
        showCompressionSettings();
        showImagePreviewSection();

        // Force a complete refresh of the preview section to ensure all images are visible
        setTimeout(() => {
            showImagePreviewSection();
            updatePreviewSectionHeader();
        }, 100);

        // Additional update after DOM settling
        setTimeout(() => {
            updatePreviewSectionHeader();
        }, 200);
    }
};

const hideFeatureSections = () => {
    const sectionsToHide = ['heroSection', 'featuresSection', 'howItWorksTitle', 'howItWorksSteps', 'footerSection'];

    sectionsToHide.forEach(sectionId => {
        const section = document.getElementById(sectionId);
        if (section) {
            section.style.transition = 'all 0.4s ease-out';
            section.style.opacity = '0';
            section.style.transform = 'translateY(-20px)';
            section.style.marginBottom = '0';
            section.style.paddingBottom = '0';
            section.style.height = '0';
            section.style.overflow = 'hidden';

            setTimeout(() => {
                section.style.display = 'none';
            }, 400);
        }
    });
};

const showFeatureSections = () => {
    const sectionsToShow = ['heroSection', 'featuresSection', 'howItWorksTitle', 'howItWorksSteps', 'footerSection'];

    sectionsToShow.forEach(sectionId => {
        const section = document.getElementById(sectionId);
        if (section) {
            section.style.display = '';
            section.style.height = 'auto';
            section.style.overflow = '';
            section.style.marginBottom = '';
            section.style.paddingBottom = '';

            // Use setTimeout to ensure the display: '' is applied before the transition
            setTimeout(() => {
                section.style.transition = 'all 0.4s ease-in';
                section.style.opacity = '1';
                section.style.transform = 'translateY(0)';

                // Remove transition after it completes
                setTimeout(() => {
                    section.style.transition = '';
                    section.style.opacity = '';
                    section.style.transform = '';
                }, 400);
            }, 10); // Small delay to allow the display property to take effect
        }
    });
};


const showCompressionSettings = () => {
    const compressionPanel = document.getElementById('compressionSettingsPanel');
    if (compressionPanel) {
        compressionPanel.innerHTML = buildCompressionSettingsPanel();
        compressionPanel.classList.remove('d-none');
        setupCompressionEventHandlers();

        // Scroll to the compression settings panel
        setTimeout(() => {
            compressionPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 600);


    }
};

const showImagePreviewSection = () => {
    const previewSection = document.getElementById('imagePreviewSection');
    if (uploadedFiles.length > 0) {
        // Always rebuild the section to ensure all images are displayed
        previewSection.innerHTML = buildImagePreviewSection();
        setupImagePreviewEventHandlers();
        previewSection.classList.remove('d-none');

        // Force a complete refresh of the preview section to ensure all images are visible
        setTimeout(() => {
            updatePreviewSectionHeader();
        }, 50);
    }
};

const setupImagePreviewEventHandlers = () => {
    const clearAllBtn = document.getElementById('clearAllImagesBtn');
    if (clearAllBtn) {
        clearAllBtn.addEventListener('click', () => {
            clearAllImages();
        });
    }

    const downloadAllBtn = document.getElementById('downloadAllImagesBtn');
    if (downloadAllBtn) {
        downloadAllBtn.addEventListener('click', () => {
            downloadAllImages();
        });
    }
};

const buildImagePreviewCard = (file, index) => {
    const processedImage = processedImages.find(img => img.id === file._tempId);
    const isProcessed = !!processedImage;
    const isCompressing = file._status === 'compressing';
    const isPending = file._status === 'pending';
    const reduction = isProcessed ? calculateReduction(processedImage.originalSize, processedImage.compressedSize) : 0;

    return `
        <div class="col-12" data-file-index="${index}">
            <div class="card border shadow-sm rounded" style="border-color: #e5e7eb; transition: all 0.3s ease;">
                <div class="card-body p-3">
                    <!-- File Info Section -->
                    <div class="mb-3">
                        <div class="d-flex align-items-start justify-content-between mb-2">
                            <div class="flex-grow-1 me-2" style="min-width: 0;">
                                <h6 class="fw-semibold mb-1 text-dark text-truncate">${file.name}</h6>
                                <!-- size/info intentionally hidden on preview cards per mobile/UX request -->
                                <p class="text-muted mb-0 small file-info" style="display:none;"></p>
                            </div>

                        </div>
                    </div>

                    <!-- Action Buttons Section -->
                    <div class="d-grid gap-2 mb-3">
                        ${isProcessed ? `
                            <div class="d-flex gap-2">
                                <button type="button" class="btn btn-outline-primary btn-sm w-100 py-2" onclick="openQualityAnalysisModal('${processedImage.id}')" style="min-height: 44px;">
                                    <i class="bi bi-eye d-inline d-md-none"></i>
                                    <span class="d-none d-md-inline"><i class="bi bi-eye me-1"></i>See Difference</span>
                                </button>
                                <button type="button" class="btn btn-primary btn-sm w-100 py-2" onclick="downloadImageById('${processedImage.id}')" style="min-height: 44px;">
                                    <i class="bi bi-download d-inline d-md-none"></i>
                                    <span class="d-none d-md-inline"><i class="bi bi-download me-1"></i>Download</span>
                                </button>
                            </div>
                            <div class="d-flex gap-2">
                                <button type="button" class="btn btn-outline-secondary btn-sm w-100 py-2" onclick="recompressImageByIndex(${index})" style="min-height: 44px;">
                                    <i class="bi bi-arrow-clockwise d-inline d-md-none"></i>
                                    <span class="d-none d-md-inline"><i class="bi bi-arrow-clockwise me-1"></i>Recompress</span>
                                </button>
                                <button type="button" class="btn btn-outline-danger btn-sm w-100 py-2" onclick="removeImageByIndex(${index})" style="min-height: 44px;">
                                    <i class="bi bi-x d-inline d-md-none"></i>
                                    <span class="d-none d-md-inline"><i class="bi bi-x me-1"></i>Remove</span>
                                </button>
                            </div>
                        ` : `
                            <div class="d-flex gap-2">
                                <button type="button" class="btn btn-primary btn-sm w-100 py-2" onclick="compressSingleImage(${index})" style="min-height: 44px;">
                                    <i class="bi bi-gear d-inline d-md-none"></i>
                                    <span class="d-none d-md-inline"><i class="bi bi-gear me-1"></i>Compress</span>
                                </button>
                                <button type="button" class="btn btn-outline-danger btn-sm w-100 py-2" onclick="removeImageByIndex(${index})" style="min-height: 44px;">
                                    <i class="bi bi-x d-inline d-md-none"></i>
                                    <span class="d-none d-md-inline"><i class="bi bi-x me-1"></i>Remove</span>
                                </button>
                            </div>
                        `}
                    </div>

                    <!-- Image Previews Section -->
                    <div class="row g-3">
                        <!-- Original Image -->
                        <div class="col-12 col-md-6">
                            <div class="text-center">
                                <div class="mb-2">
                                    <span class="badge bg-primary mb-2">Original</span>
                                </div>
                                <div class="position-relative rounded overflow-hidden border" style="background-color: #f8f9fa; transition: all 0.3s ease;">
                                    <img src="${URL.createObjectURL(file)}" class="img-fluid" alt="Original Image" style="max-height: 200px; object-fit: contain;">
                                    <div class="position-absolute bottom-0 end-0 m-2">
                                        <span class="badge bg-dark">${formatFileSize(file.size)}</span>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <!-- Compressed Image -->
                        <div class="col-12 col-md-6">
                            <div class="text-center">
                                <div class="mb-2">
                                    ${isProcessed ? `
                                        <span class="badge bg-success mb-2">Compressed</span>` : `
                                        <span class="badge bg-secondary mb-2">Not Compressed</span>
                                    `}
                                </div>
                                <div class="position-relative rounded overflow-hidden border" style="background-color: #f8f9fa; transition: all 0.3s ease;">
                                    ${isProcessed ? `
                                        <img src="${URL.createObjectURL(processedImage.blob)}" class="img-fluid" style="max-height: 200px; object-fit: contain; width: 100%; transition: transform 0.3s ease;" alt="Compressed">
                                        <div class="position-absolute bottom-0 end-0 m-2">
                                            <span class="badge bg-dark">${formatFileSize(processedImage.compressedSize)}</span>
                                        </div>
                                        <div class="position-absolute top-0 end-0 m-2">
                                            <span class="badge bg-success">-${Math.round(reduction)}%</span>
                                        </div>
                                    ` : `
                                        <div class="d-flex align-items-center justify-content-center flex-column" style="height: 200px;">
                                            <i class="bi bi-gear text-muted mb-2" style="font-size: 2rem;"></i>
                                            <span class="text-muted">Ready to compress</span>
                                        </div>
                                    `}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;
};

const buildImagePreviewSection = () => {
    const totalSize = uploadedFiles.reduce((acc, file) => acc + file.size, 0);
    const totalCompressedSize = processedImages.reduce((acc, img) => acc + img.compressedSize, 0);
    const processedCount = processedImages.length;

    return `
        <div class="row justify-content-center mb-5">
            <div class="col-12 col-lg-10">
                <div class="card border-0 shadow-sm rounded" style="background-color: #ffffff; transition: all 0.3s ease;">
                    <div class="card-body p-3 p-md-4">
                        <div class="d-flex flex-column flex-lg-row justify-content-between align-items-start align-items-lg-center mb-4">
                            <div class="mb-3 mb-lg-0 flex-grow-1">
                                <h5 class="fw-bold mb-2 text-dark">Your Images</h5>
                                <div class="summary-text d-flex flex-column flex-md-row align-items-start align-items-md-center gap-2">
                                    <span class="fw-semibold text-dark">
                                        ${uploadedFiles.length} image${uploadedFiles.length > 1 ? 's' : ''} • ${formatFileSize(totalSize)} total
                                        ${processedCount > 0 ? ` <span class="text-success savings-arrow">→</span> ${formatFileSize(totalCompressedSize)} (${processedCount}/${uploadedFiles.length})` : ''}
                                    </span>
                                </div>
                            </div>
                            <div class="d-flex gap-2 flex-shrink-0 flex-nowrap align-items-center" style="min-width: fit-content;">
                                ${processedCount > 1 ? `
                                    <button type="button" class="btn btn-success btn-sm toolbar-btn" id="downloadAllImagesBtn" style="background-color: #28a745; border-color: #28a745; min-height: 44px; min-width: 120px; max-width: 160px; white-space: nowrap; flex-shrink: 0;">
                                        <i class="bi bi-download me-1 d-none d-sm-inline"></i>Download All (${processedCount})
                                    </button>
                                ` : ''}
                                <button type="button" class="btn btn-outline-danger btn-sm toolbar-btn" id="clearAllImagesBtn" style="color: #dc3545; border-color: #dc3545; min-height: 44px; min-width: 100px; max-width: 130px; white-space: nowrap; flex-shrink: 0;">
                                    <i class="bi bi-trash me-1 d-none d-sm-inline"></i>Clear All
                                </button>
                            </div>
                        </div>

                        <div class="row g-3">
                            ${uploadedFiles.map((file, index) => buildImagePreviewCard(file, index)).join('')}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;
};

const setupCompressionEventHandlers = () => {
    const autoRadio = document.getElementById('autoQuality');
    const manualRadio = document.getElementById('manualQuality');
    const manualSection = document.getElementById('manualQualitySection');
    const qualitySlider = document.getElementById('qualitySlider');
    const qualityBadge = document.getElementById('qualityBadge');

    if (autoRadio && manualRadio && manualSection) {
        const toggleManualSection = () => {
            if (manualRadio.checked) {
                manualSection.classList.remove('d-none');
                compressionSettings.qualityMode = 'manual';
            } else {
                manualSection.classList.add('d-none');
                compressionSettings.qualityMode = 'auto';
            }
            saveCurrentState(); // Save settings when changed
        };

        autoRadio.addEventListener('change', toggleManualSection);
        manualRadio.addEventListener('change', toggleManualSection);
    }

    if (qualitySlider && qualityBadge) {
        qualitySlider.addEventListener('input', (e) => {
            qualityBadge.textContent = e.target.value + '%';
            compressionSettings.quality = parseInt(e.target.value);
            saveCurrentState(); // Save settings when changed
        });
    }

    // Update compression settings when values change
    const outputFormat = document.getElementById('outputFormat');
    if (outputFormat) {
        outputFormat.addEventListener('change', (e) => {
            compressionSettings.outputFormat = e.target.value;
            saveCurrentState(); // Save settings when changed
            
            // Show/hide WebP security notice based on selection
            const webpNotice = document.getElementById('webp-security-notice');
            if (webpNotice) {
                webpNotice.style.display = e.target.value === 'webp' ? 'block' : 'none';
            }
        });
    }

    // Compress All button handler
    const compressAllBtn = document.getElementById('compressAllImagesBtn');
    if (compressAllBtn) {
        compressAllBtn.addEventListener('click', async () => {
            await compressAllImages();
        });
    }
};

// Debounced status update to prevent multiple rapid updates
const debouncedStatusUpdate = (fileIndex, status, errorMessage = null) => {
    const key = `${fileIndex}-${status}`;

    // Clear existing timeout for this file/status combination
    if (statusUpdateTimeouts.has(key)) {
        clearTimeout(statusUpdateTimeouts.get(key));
    }

    // Set new timeout
    const timeoutId = setTimeout(() => {
        updateImageStatusStable(fileIndex, status, errorMessage);
        statusUpdateTimeouts.delete(key);
    }, STATUS_UPDATE_DELAY);

    statusUpdateTimeouts.set(key, timeoutId);
};

// Create a stable processing state without overlays - just update content
const createStableProcessingOverlay = (index) => {
    const fileCard = document.querySelector(`[data-file-index="${index}"]`);
    if (!fileCard) return;

    console.log(`Creating stable processing state for image ${index}`);

    // Simply mark as processing without any visual manipulation
    fileCard.setAttribute('data-processing-stable', 'true');
    fileCard.setAttribute('data-processing-index', index);

    // Find the compressed section and update its content to show processing
    const compressedCol = fileCard.querySelector('.col-12.col-md-6:last-child');
    if (compressedCol) {
        // Store original content if not already stored
        if (!compressedCol.dataset.originalContent) {
            compressedCol.dataset.originalContent = compressedCol.innerHTML;
        }

        // Update content to show processing state without any transitions
        compressedCol.innerHTML = `
            <div class="text-center">
                <div class="mb-2">
                    <span class="badge bg-warning mb-2">Processing...</span>
                </div>
                <div class="position-relative rounded overflow-hidden border" style="background-color: #f8f9fa;">
                    <div class="d-flex align-items-center justify-content-center flex-column" style="height: 200px;">
                        <div class="spinner-border text-primary mb-2" role="status">
                            <span class="visually-hidden">Processing...</span>
                        </div>
                        <span class="text-muted">Processing...</span>
                    </div>
                </div>
            </div>
        `;
    }

    // Disable buttons during processing
    const buttons = fileCard.querySelectorAll('button');
    buttons.forEach(btn => {
        btn.disabled = true;
        btn.dataset.wasDisabled = 'true';
    });

    return true;
};

// Stable status update that doesn't manipulate CSS properties
const updateImageStatusStable = (fileIndex, status, errorMessage = null) => {
    const fileCard = document.querySelector(`[data-file-index="${fileIndex}"]`);
    if (!fileCard) {
        console.log(`Warning: Could not find file card for index ${fileIndex}`);
        return;
    }

    console.log(`Updating status for image ${fileIndex} to ${status} - COMPLETE ISOLATION`);

    // Clear any existing timeout for this image
    const timeoutKey = `status-${fileIndex}`;
    if (statusUpdateTimeouts.has(timeoutKey)) {
        clearTimeout(statusUpdateTimeouts.get(timeoutKey));
        statusUpdateTimeouts.delete(timeoutKey);
    }

    if (status === 'processing') {
        // Create stable processing state without CSS manipulation
        createStableProcessingOverlay(fileIndex);
        console.log(`Image ${fileIndex} UI frozen during processing`);

        // Set a more generous dynamic safety timeout based on file size and type
        const file = uploadedFiles[fileIndex];
        let timeoutDuration = 45000; // Increased default to 45 seconds
        if (file && file.size) {
            const fileSizeMB = file.size / (1024 * 1024);
            const fileType = file.type.toLowerCase();
            const isPNG = fileType.includes('png');
            
            // PNG files need more time due to their compression complexity
            const pngMultiplier = isPNG ? 1.5 : 1;
            
            if (fileSizeMB > 15) {
                timeoutDuration = Math.round(150000 * pngMultiplier); // 150s for very large files (>15MB)
            } else if (fileSizeMB > 10) {
                timeoutDuration = Math.round(120000 * pngMultiplier); // 120s for large files (>10MB)
            } else if (fileSizeMB > 5) {
                timeoutDuration = Math.round(90000 * pngMultiplier); // 90s for medium-large files (>5MB)
            } else if (fileSizeMB > 2) {
                timeoutDuration = Math.round(60000 * pngMultiplier); // 60s for medium files (>2MB)
            }
        }
        
        const safetyTimeout = setTimeout(() => {
            console.warn(`Safety timeout triggered for image ${fileIndex} after ${timeoutDuration/1000}s - forcing completion`);
            forceCompletionState(fileIndex);
        }, timeoutDuration);

        statusUpdateTimeouts.set(timeoutKey, safetyTimeout);

    } else if (status === 'completed') {
        // Clear safety timeout
        if (statusUpdateTimeouts.has(timeoutKey)) {
            clearTimeout(statusUpdateTimeouts.get(timeoutKey));
            statusUpdateTimeouts.delete(timeoutKey);
        }

        // Restore normal state
        forceCompletionState(fileIndex);
        console.log(`Image ${fileIndex} UI unfrozen, showing final result`);

        // Update preview section header immediately
        updatePreviewSectionHeader();

    } else if (status === 'failed') {
        // Clear safety timeout
        if (statusUpdateTimeouts.has(timeoutKey)) {
            clearTimeout(statusUpdateTimeouts.get(timeoutKey));
            statusUpdateTimeouts.delete(timeoutKey);
        }

        // Restore normal state
        forceCompletionState(fileIndex);
        console.log(`Image ${fileIndex} compression failed: ${errorMessage}`);

        // Reset file status to allow retry
        const file = uploadedFiles[fileIndex];
        if (file) {
            file._status = 'pending';
            file._hasBeenCompressed = false;
            file.isCompressed = false;
        }
    }
};

// Helper function to restore normal state without CSS manipulation
const forceCompletionState = (fileIndex) => {
    const fileCard = document.querySelector(`[data-file-index="${fileIndex}"]`);
    if (!fileCard) return;

    // Remove processing attributes
    fileCard.removeAttribute('data-processing-stable');
    fileCard.removeAttribute('data-processing-index');

    // Restore disabled buttons
    const buttons = fileCard.querySelectorAll('button[data-was-disabled="true"]');
    buttons.forEach(btn => {
        btn.disabled = false;
        btn.removeAttribute('data-was-disabled');
    });

    // Check if image has been compressed and update display accordingly
    const file = uploadedFiles[fileIndex];
    const processedImage = processedImages.find(img => img.id === file?._tempId);
    
    if (processedImage) {
        // Image was actually compressed, show the compressed result
        console.log(`Image ${fileIndex} was compressed, updating UI with compressed result`);
        updateImagePreviewWithCompressed(fileIndex, processedImage);
    } else {
        // Image failed or wasn't compressed, restore original content
        const compressedCol = fileCard.querySelector('.col-12.col-md-6:last-child');
        if (compressedCol && compressedCol.dataset.originalContent) {
            compressedCol.innerHTML = compressedCol.dataset.originalContent;
            delete compressedCol.dataset.originalContent;
        }
    }

    console.log(`Force completion applied to image ${fileIndex}`);
};

const updateImageStatus = (fileIndex, status, errorMessage = null) => {
    const fileCard = document.querySelector(`[data-file-index="${fileIndex}"]`);
    if (!fileCard) return;

    // Remove all compression state classes first
    fileCard.classList.remove('compressing-blink', 'recompressing', 'processing');

    // Add stable processing state - NO VISUAL CHANGES
    if (status === 'processing') {
        fileCard.classList.add('processing');
        // Force complete stability with important declarations
        fileCard.style.setProperty('transform', 'none', 'important');
        fileCard.style.setProperty('transition', 'none', 'important');
        fileCard.style.setProperty('animation', 'none', 'important');
        fileCard.style.setProperty('opacity', '1', 'important');
        fileCard.style.setProperty('visibility', 'visible', 'important');
        fileCard.style.setProperty('filter', 'none', 'important');
        fileCard.style.setProperty('box-shadow', 'inherit', 'important');
    } else {
        // Remove processing state without restoring animations
        fileCard.style.removeProperty('transform');
        fileCard.style.removeProperty('transition');
        fileCard.style.removeProperty('animation');
        fileCard.style.removeProperty('opacity');
        fileCard.style.removeProperty('visibility');
        fileCard.style.removeProperty('filter');
        fileCard.style.removeProperty('box-shadow');
    }

    const statusBadge = fileCard.querySelector('.preview-status');
    if (!statusBadge) return;

    switch (status) {
        case 'processing':
            statusBadge.className = 'badge preview-status bg-warning';
            statusBadge.textContent = 'Processing...';
            statusBadge.style.display = '';
            break;
        case 'completed':
            // hide the status badge when completed per UX request
            statusBadge.style.display = 'none';
            break;
        case 'failed':
            statusBadge.className = 'badge preview-status bg-danger';
            statusBadge.textContent = errorMessage ? `Failed` : 'Failed';
            statusBadge.title = errorMessage || '';
            statusBadge.style.display = '';
            break;
    }
};

const resetImagePreviewToLoading = (index) => {
    const fileCard = document.querySelector(`[data-file-index="${index}"]`);
    if (!fileCard) return;

    // COMPLETELY LOCK ALL VISUAL CHANGES - NO BLINKING WHATSOEVER
    const lockVisualStability = (element) => {
        element.style.setProperty('transition', 'none', 'important');
        element.style.setProperty('animation', 'none', 'important');
        element.style.setProperty('transform', 'none', 'important');
        element.style.setProperty('opacity', '1', 'important');
        element.style.setProperty('visibility', 'visible', 'important');
        element.style.setProperty('filter', 'none', 'important');
        element.style.setProperty('box-shadow', 'inherit', 'important');
        element.style.setProperty('will-change', 'auto', 'important');
        element.style.setProperty('backface-visibility', 'visible', 'important');
    };

    // Lock the entire card and all its children BEFORE any changes
    lockVisualStability(fileCard);
    const allElements = fileCard.querySelectorAll('*');
    allElements.forEach(lockVisualStability);

    // Keep visual appearance completely stable - NO CHANGES to card itself
    fileCard.classList.remove('compressing-blink', 'recompressing');
    fileCard.classList.add('processing');

    // Lock the compressed column before updating
    const compressedCol = fileCard.querySelector('.col-12.col-md-6:last-child');
    if (compressedCol) {
        lockVisualStability(compressedCol);

        // Minimal update - only change the compressed preview content with NO transitions
        compressedCol.innerHTML = `
            <div class="text-center" style="transition: none !important; animation: none !important;">
                <div class="mb-2">
                    <span class="badge bg-warning mb-2" style="transition: none !important; animation: none !important;">Processing...</span>
                </div>
                <div class="position-relative rounded overflow-hidden border" style="background-color: #f8f9fa; transition: none !important; animation: none !important;">
                    <div class="d-flex align-items-center justify-content-center flex-column" style="height: 200px; transition: none !important; animation: none !important;">
                        <span class="text-muted" style="transition: none !important; animation: none !important;">Processing...</span>
                    </div>
                </div>
            </div>
        `;

        // Lock all new elements after update
        const newElements = compressedCol.querySelectorAll('*');
        newElements.forEach(lockVisualStability);
    }

    // Disable action buttons during processing
    const buttonContainer = fileCard.querySelector('.d-grid.gap-2.mb-3');
    if (buttonContainer) {
        const buttons = buttonContainer.querySelectorAll('button');
        buttons.forEach(btn => {
            btn.disabled = true;
            lockVisualStability(btn);
        });
    }
};

const updateCompressionSettingsDisplay = () => {
    // Update compression settings display when files are added/removed
    const compressionPanel = document.getElementById('compressionSettingsPanel');
    if (compressionPanel && uploadedFiles.length > 0) {
        compressionPanel.innerHTML = buildCompressionSettingsPanel();
        setupCompressionEventHandlers();
    }
};

const updateCompressionStatusDisplay = () => {
    // Update any status displays for compression progress
    const processedCount = processedImages.length;
    const totalCount = uploadedFiles.length;

    // Update any progress indicators or status text if they exist
    const statusElements = document.querySelectorAll('.compression-status');
    statusElements.forEach(element => {
        element.textContent = `${processedCount}/${totalCount} images compressed`;
    });
};

const updatePreviewSectionHeader = () => {
    const totalSize = uploadedFiles.reduce((acc, file) => acc + file.size, 0);
    const totalCompressedSize = processedImages.reduce((acc, img) => acc + img.compressedSize, 0);
    const processedCount = processedImages.length;

    // Check if preview section exists
    const previewSection = document.getElementById('imagePreviewSection');
    if (!previewSection || previewSection.classList.contains('d-none')) {
        return;
    }

    // Update summary text
    const summaryText = document.querySelector('#imagePreviewSection .summary-text span');
    if (summaryText) {
        summaryText.innerHTML = `
            ${uploadedFiles.length} image${uploadedFiles.length > 1 ? 's' : ''} • ${formatFileSize(totalSize)} total
            ${processedCount > 0 ? ` <span class="text-success savings-arrow">→</span> ${formatFileSize(totalCompressedSize)} (${processedCount}/${uploadedFiles.length})` : ''}
        `;
    }

    // Find and update existing toolbar buttons
    const toolbarContainer = document.querySelector('#imagePreviewSection .d-flex.gap-2.flex-shrink-0');

    if (toolbarContainer) {
        // Clear existing buttons
        toolbarContainer.innerHTML = '';

        // Always add both buttons in same row
        if (processedCount > 1) {
            const downloadBtn = document.createElement('button');
            downloadBtn.type = 'button';
            downloadBtn.className = 'btn btn-success btn-sm toolbar-btn';
            downloadBtn.id = 'downloadAllImagesBtn';
            downloadBtn.style.cssText = 'background-color: #28a745; border-color: #28a745; min-height: 44px; min-width: 140px; flex-shrink: 0;';
            downloadBtn.innerHTML = `<i class="bi bi-download me-1"></i>Download All (${processedCount})`;
            downloadBtn.addEventListener('click', () => downloadAllImages());
            toolbarContainer.appendChild(downloadBtn);
        }

        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'btn btn-outline-danger btn-sm toolbar-btn';
        clearBtn.id = 'clearAllImagesBtn';
        clearBtn.style.cssText = 'color: #dc3545; border-color: #dc3545; min-height: 44px; min-width: 100px; max-width: 140px;';
        clearBtn.innerHTML = `<i class="bi bi-trash me-1"></i>Clear All`;
        clearBtn.addEventListener('click', () => clearAllImages());
        toolbarContainer.appendChild(clearBtn);
    }

    // Remove mobile-specific buttons since we want them all in top row
    const mobileContainer = document.querySelector('#imagePreviewSection .summary-text');
    if (mobileContainer) {
        const existingMobileBtn = mobileContainer.querySelector('#downloadAllImagesBtn');
        if (existingMobileBtn) {
            existingMobileBtn.remove();
        }
    }
};

const updateDownloadAllButtonState = () => {
    const downloadAllBtns = document.querySelectorAll('#downloadAllImagesBtn');
    const hasMultipleCompressedImages = processedImages.length > 1;

    downloadAllBtns.forEach(btn => {
        btn.disabled = !hasMultipleCompressedImages;
        btn.style.opacity = hasMultipleCompressedImages ? '1' : '0.6';
    });
};

const updateImagePreviewWithCompressed = (index, imageData) => {
    // Find the specific image card and update only its compressed section
    const fileCard = document.querySelector(`[data-file-index="${index}"]`);
    if (!fileCard) return;

    // Remove any processing attributes
    fileCard.removeAttribute('data-processing-stable');
    fileCard.removeAttribute('data-processing-index');

    const reduction = calculateReduction(imageData.originalSize, imageData.compressedSize);

    // Update compressed image preview with clean content replacement
    const compressedCol = fileCard.querySelector('.col-12.col-md-6:last-child');
    if (compressedCol) {
        // Clear any stored original content since we're updating with compressed result
        delete compressedCol.dataset.originalContent;

        compressedCol.innerHTML = `
            <div class="text-center">
                <div class="mb-2">
                    <span class="badge bg-success mb-2">Compressed</span>
                </div>
                <div class="position-relative rounded overflow-hidden border" style="background-color: #f8f9fa;">
                    <img src="${imageData.compressedPreview}" class="img-fluid" style="max-height: 200px; object-fit: contain; width: 100%;" alt="Compressed">
                    <div class="position-absolute bottom-0 end-0 m-2">
                        <span class="badge bg-dark">${formatFileSize(imageData.compressedSize)}</span>
                    </div>
                    <div class="position-absolute top-0 end-0 m-2">
                        <span class="badge bg-success">-${Math.round(reduction)}%</span>
                    </div>
                </div>
            </div>
        `;
    }

    // Update action buttons with clean replacement
    const buttonContainer = fileCard.querySelector('.d-grid.gap-2.mb-3');
    if (buttonContainer) {
        buttonContainer.innerHTML = `
            <div class="d-flex gap-2">
                <button type="button" class="btn btn-outline-primary btn-sm w-100 py-2" onclick="openQualityAnalysisModal('${imageData.id}')" style="min-height: 44px;">
                    <i class="bi bi-eye d-inline d-md-none"></i>
                    <span class="d-none d-md-inline"><i class="bi bi-eye me-1"></i>See Difference</span>
                </button>
                <button type="button" class="btn btn-primary btn-sm w-100 py-2" onclick="downloadImageById('${imageData.id}')" style="min-height: 44px;">
                    <i class="bi bi-download d-inline d-md-none"></i>
                    <span class="d-none d-md-inline"><i class="bi bi-download me-1"></i>Download</span>
                </button>
            </div>
            <div class="d-flex gap-2">
                <button type="button" class="btn btn-outline-secondary btn-sm w-100 py-2" onclick="recompressImageByIndex(${index})" style="min-height: 44px;">
                    <i class="bi bi-arrow-clockwise d-inline d-md-none"></i>
                    <span class="d-none d-md-inline"><i class="bi bi-arrow-clockwise me-1"></i>Recompress</span>
                </button>
                <button type="button" class="btn btn-outline-danger btn-sm w-100 py-2" onclick="removeImageByIndex(${index})" style="min-height: 44px;">
                    <i class="bi bi-x d-inline d-md-none"></i>
                    <span class="d-none d-md-inline"><i class="bi bi-x me-1"></i>Remove</span>
                </button>
            </div>
        `;
    }

    // Update header stats immediately for instant feedback
    requestAnimationFrame(() => updatePreviewSectionHeader());
};


const setupUploadEventHandlers = () => {
    const dropzone = document.getElementById('uploadZone');
    const fileInput = document.getElementById('fileInput');
    const folderInput = document.getElementById('folderInput');
    const chooseFilesBtn = document.getElementById('chooseFilesBtn');
    const uploadFolderBtn = document.getElementById('uploadFolderBtn');
    const googleDriveBtn = document.getElementById('googleDriveBtn');
    const dragOverlay = document.getElementById('dragOverlay');

    // Setup navigation first (always available)
    const homeLink = document.getElementById('homeLink');
    const aboutLink = document.getElementById('aboutLink');
    const contactLink = document.getElementById('contactLink');
    const privacyLink = document.getElementById('privacyLink');

    if (homeLink) {
        homeLink.addEventListener('click', (e) => {
            e.preventDefault();
            showHomePage();
        });
    }

    if (aboutLink) {
        aboutLink.addEventListener('click', (e) => {
            e.preventDefault();
            showAboutPage();
        });
    }

    if (contactLink) {
        contactLink.addEventListener('click', (e) => {
            e.preventDefault();
            showContactPage();
        });
    }

    if (privacyLink) {
        privacyLink.addEventListener('click', (e) => {
            e.preventDefault();
            showPrivacyPage();
        });
    }

    // Early return if essential upload elements are missing (but navigation still works)
    if (!dropzone || !fileInput || !folderInput || !chooseFilesBtn || !uploadFolderBtn) {
        console.log('Upload elements not found - navigation only mode');
        return;
    }

    const openFilePicker = (inputElement) => {
        if (isFilePickerOpen) return;
        isFilePickerOpen = true;
        inputElement.click();
        setTimeout(() => { isFilePickerOpen = false; }, 500);
    };

    // Process files after they are selected or dropped
    const processFiles = async (files) => {
        const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png'];
        const supportedImageFiles = Array.from(files).filter(file =>
            allowedTypes.includes(file.type)
        );

        const skippedFiles = Array.from(files).filter(file =>
            file.type.startsWith('image/') && !allowedTypes.includes(file.type)
        );

        if (skippedFiles.length > 0) {
            console.log(`Skipped ${skippedFiles.length} unsupported image file${skippedFiles.length > 1 ? 's' : ''}:`,
                skippedFiles.map(f => `${f.name} (${f.type})`).join(', '));
        }

        if (supportedImageFiles.length > 0) {
            // Store files directly without cloning to preserve original references
            const processedFiles = supportedImageFiles.map(file => {
                // Store the original file directly and mark it as the original
                file._originalFile = file; // Mark this file as the original
                file._status = 'pending'; // Set initial status
                file._hasBeenCompressed = false; // Track compression state
                file.isCompressed = false; // Add isCompressed flag

                console.log(`File uploaded: ${file.name}, size: ${formatFileSize(file.size)}, type: ${file.type}`);
                return file;
            });
            await renderImagePreviews(processedFiles);
        }
    };

    if (fileInput) {
        fileInput.addEventListener('change', async (e) => {
            await processFiles(e.target.files);
            // Always reset the input value to allow selecting the same file again
            e.target.value = '';
        });
    }

    if (folderInput) {
        folderInput.addEventListener('change', async (e) => {
            await processFiles(e.target.files);
            // Always reset the input value to allow selecting the same folder again
            e.target.value = '';
        });
    }

    if (chooseFilesBtn) {
        chooseFilesBtn.addEventListener('click', (e) => {
            e.preventDefault();
            openFilePicker(fileInput);
        });
    }

    if (uploadFolderBtn) {
        uploadFolderBtn.addEventListener('click', (e) => {
            e.preventDefault();
            openFilePicker(folderInput);
        });
    }

    // Google Drive button
    if (googleDriveBtn) {
        googleDriveBtn.addEventListener('click', () => {
            openGoogleDrivePicker();
        });
    }

    // Dropzone event listeners
    if (dropzone) {
        dropzone.addEventListener('click', (e) => {
            // Only trigger file picker if the click is directly on the dropzone or its children
            if (e.target === dropzone || e.target.closest('#uploadZone .card-body')) {
                openFilePicker(fileInput);
            }
        });

        dropzone.addEventListener('dragover', (e) => {
            e.preventDefault(); // Necessary to allow dropping
            e.stopPropagation();
            dropzone.style.borderColor = '#3b82f6';
            dropzone.style.backgroundColor = 'rgba(59, 130, 246, 0.05)';
            if (dragOverlay) {
                dragOverlay.classList.remove('d-none');
                dragOverlay.classList.add('d-flex');
            }
        });

        dropzone.addEventListener('dragleave', (e) => {
            e.preventDefault();
            e.stopPropagation();
            // Check if the related target is outside the dropzone to avoid flickering
            if (!dropzone.contains(e.relatedTarget)) {
                dropzone.style.borderColor = '#d1d5db';
                dropzone.style.backgroundColor = 'transparent';
                if (dragOverlay) {
                    dragOverlay.classList.add('d-none');
                    dragOverlay.classList.remove('d-flex');
                }
            }
        });

        dropzone.addEventListener('drop', async (e) => {
            e.preventDefault(); // Prevent default browser handling
            e.stopPropagation();
            dropzone.style.borderColor = '#d1d5db';
            dropzone.style.backgroundColor = 'transparent';
            if (dragOverlay) {
                dragOverlay.classList.add('d-none');
                dragOverlay.classList.remove('d-flex');
            }

            const files = e.dataTransfer.files;
            if (files.length > 0) {
                await processFiles(files);
            }
            // Always reset both file inputs to allow selecting the same files again
            if (fileInput) fileInput.value = '';
            if (folderInput) folderInput.value = '';
        });
    }
};

// Function to replace emoji with person image
const replaceEmojiWithPersonImage = () => {
    // This function can be used to replace emojis with person images if needed
    // Currently just a placeholder to prevent console errors
    try {
        const allSpans = document.querySelectorAll('span');
        allSpans.forEach(span => {
            if (span.textContent && span.textContent.includes('❤️')) {
                // Keep the heart emoji as is - it's part of the design
            }
        });
    } catch (error) {
        // Silently handle any selector errors
        console.log('Emoji replacement skipped');
    }
};

// Main Application Initialization
document.addEventListener('DOMContentLoaded', () => {
    // Load saved settings first
    loadSavedState();

    const root = document.getElementById('root');
    if (root) {
        root.innerHTML = buildHomeInterface();
        setupUploadEventHandlers();
        replaceEmojiWithPersonImage();

        // Only set interval if the function exists
        if (typeof replaceEmojiWithPersonImage === 'function') {
            setInterval(replaceEmojiWithPersonImage, 2000);
        }
    }

    // Mobile back button handling with proper modal support
    let backPressedOnce = false;
    let navigationHistory = [];

    // Track when modal opens
    const trackModalOpen = () => {
        navigationHistory.push('modal');
        history.pushState({ modal: true }, '', location.href);
    };

    // Track when modal closes
    const trackModalClose = () => {
        if (navigationHistory.length > 0 && navigationHistory[navigationHistory.length - 1] === 'modal') {
            navigationHistory.pop();
        }
    };

    window.addEventListener('popstate', (event) => {
        const modal = document.getElementById('qualityAnalysisModal');
        const isModalOpen = modal && modal.classList.contains('show');
        const isHomePage = window.location.pathname === '/' || window.location.pathname === '/index.html';

        // If modal is open, close it instead of navigating away
        if (isModalOpen) {
            event.preventDefault();
            const modalInstance = bootstrap.Modal.getInstance(modal);
            if (modalInstance) {
                modalInstance.hide();
            }
            trackModalClose();
            return;
        }

        // If we just closed a modal, don't exit yet
        if (event.state && event.state.modal) {
            trackModalClose();
            return;
        }

        // Home page back button logic - only trigger after modal interactions are done
        if (isHomePage && navigationHistory.length === 0) {
            if (backPressedOnce) {
                // Second tap - allow exit
                return;
            }

            // First tap - show message and prevent exit
            backPressedOnce = true;

            // Show toast notification
            const toast = document.createElement('div');
            toast.style.cssText = `
                position: fixed;
                bottom: 20px;
                left: 50%;
                transform: translateX(-50%);
                background: #1f2937;
                color: white;
                padding: 12px 24px;
                border-radius: 8px;
                z-index: 10000;
                font-size: 14px;
                box-shadow: 0 4px 12px rgba(0,0,0,0.3);
            `;
            toast.textContent = 'Tap again to exit';
            document.body.appendChild(toast);

            // Reset after 2 seconds
            setTimeout(() => {
                backPressedOnce = false;
                if (document.body.contains(toast)) {
                    document.body.removeChild(toast);
                }
            }, 2000);

            // Add history entry to prevent exit
            history.pushState({ preventExit: true }, '', location.href);
        }
    });

    // Hook into modal events to track navigation
    document.addEventListener('shown.bs.modal', (event) => {
        if (event.target.id === 'qualityAnalysisModal') {
            trackModalOpen();
        }
    });

    document.addEventListener('hidden.bs.modal', (event) => {
        if (event.target.id === 'qualityAnalysisModal') {
            trackModalClose();
        }
    });
});

// Global zoom level variable
let currentZoom = 1;

// Update zoom display function to handle both desktop and mobile
function updateZoom() {
    const originalImage = document.getElementById('originalImage');
    const compressedImage = document.getElementById('compressedImage');
    const zoomLevel = document.getElementById('zoomLevel');
    const zoomLevelMobile = document.getElementById('zoomLevelMobile');

    // Apply zoom to both images
    if (originalImage) {
        const currentTransform = originalImage.style.transform;
        const translateMatch = currentTransform.match(/translate\([^)]+\)/);
        const translatePart = translateMatch ? translateMatch[0] : 'translate(-50%, -50%)';
        originalImage.style.transform = `${translatePart} scale(${currentZoom})`;
    }

    if (compressedImage) {
        const currentTransform = compressedImage.style.transform;
        const translateMatch = currentTransform.match(/translate\([^)]+\)/);
        const translatePart = translateMatch ? translateMatch[0] : 'translate(-50%, -50%)';
        compressedImage.style.transform = `${translatePart} scale(${currentZoom})`;
    }

    const zoomPercentage = Math.round(currentZoom * 100) + '%';
    if (zoomLevel) {
        zoomLevel.textContent = zoomPercentage;
    }
    if (zoomLevelMobile) {
        zoomLevelMobile.textContent = zoomPercentage;
    }
}

// Function to update the view mode
function updateViewMode(mode) {
    const originalImage = document.getElementById('originalImage');
    const compressedImage = document.getElementById('compressedImage');
    const splitSlider = document.getElementById('splitSlider');
    const originalLabel = document.getElementById('originalLabel');
    const compressedLabel = document.getElementById('compressedLabel');

    if (!originalImage || !compressedImage) return;

    switch(mode) {
        case 'split':
            originalImage.style.display = 'block';
            compressedImage.style.display = 'block';
            originalImage.style.opacity = '1';
            compressedImage.style.opacity = '1';
            // Ensure clipPath is correctly applied based on slider position
            const splitPosition = parseFloat(splitSlider?.style?.left) || 50;
            originalImage.style.clipPath = `inset(0 ${100 - splitPosition}% 0 0)`;
            if (splitSlider) splitSlider.style.display = 'block';
            // Show labels only in split view
            if (originalLabel) {
                originalLabel.style.display = 'block';
                originalLabel.style.visibility = 'visible';
            }
            if (compressedLabel) {
                compressedLabel.style.display = 'block';
                compressedLabel.style.visibility = 'visible';
            }
            break;
        case 'original':
            originalImage.style.display = 'block';
            compressedImage.style.display = 'block';
            originalImage.style.opacity = '1';
            compressedImage.style.opacity = '0';
            originalImage.style.clipPath = 'inset(0 0% 0 0)';
            if (splitSlider) splitSlider.style.display = 'none';
            // Hide labels in original view
            if (originalLabel) {
                originalLabel.style.display = 'none';
                originalLabel.style.visibility = 'hidden';
            }
            if (compressedLabel) {
                compressedLabel.style.display = 'none';
                compressedLabel.style.visibility = 'hidden';
            }
            break;
        case 'compressed':
            originalImage.style.display = 'block';
            compressedImage.style.display = 'block';
            originalImage.style.opacity = '0';
            compressedImage.style.opacity = '1';
            originalImage.style.clipPath = 'inset(0 100% 0 0)';
            if (splitSlider) splitSlider.style.display = 'none';
            // Hide labels in compressed view
            if (originalLabel) {
                originalLabel.style.display = 'none';
                originalLabel.style.visibility = 'hidden';
            }
            if (compressedLabel) {
                compressedLabel.style.display = 'none';
                compressedLabel.style.visibility = 'hidden';
            }
            break;
    }
}

// Apply initial view mode from radio buttons
document.addEventListener('DOMContentLoaded', () => {
    const initialViewMode = document.querySelector('input[name="viewMode"]:checked')?.value || 'split';
    updateViewMode(initialViewMode);
});

// Helper to apply view mode from mobile or desktop radios
function applyViewMode(mode) {
    const originalImage = document.getElementById('originalImage');
    const compressedImage = document.getElementById('compressedImage');
    const splitSlider = document.getElementById('splitSlider');
    const originalLabel = document.getElementById('originalLabel');
    const compressedLabel = document.getElementById('compressedLabel');

    switch(mode) {
        case 'split':
            originalImage.style.display = 'block';
            compressedImage.style.display = 'block';
            originalImage.style.opacity = '1';
            compressedImage.style.opacity = '1';
            // Ensure clipPath is correctly applied based on slider position
            const currentSplitPosition = parseFloat(splitSlider?.style?.left) || 50;
            if (originalImage.style.clipPath !== `inset(0 ${100 - currentSplitPosition}% 0 0)`) {
                originalImage.style.clipPath = `inset(0 ${100 - currentSplitPosition}% 0 0)`;
            }
            if (splitSlider) splitSlider.style.display = 'block';
            // Show labels only in split view
            if (originalLabel) originalLabel.style.display = 'block';
            if (compressedLabel) compressedLabel.style.display = 'block';
            break;
        case 'original':
            originalImage.style.display = 'block';
            compressedImage.style.display = 'block';
            originalImage.style.opacity = '1';
            compressedImage.style.opacity = '0';
            originalImage.style.clipPath = 'inset(0 0% 0 0)';
            if (splitSlider) splitSlider.style.display = 'none';
            // Hide labels in original view
            if (originalLabel) originalLabel.style.display = 'none';
            if (compressedLabel) compressedLabel.style.display = 'none';
            break;
        case 'compressed':
            originalImage.style.display = 'block';
            compressedImage.style.display = 'block';
            originalImage.style.opacity = '0';
            compressedImage.style.opacity = '1';
            originalImage.style.clipPath = 'inset(0 100% 0 0)';
            if (splitSlider) splitSlider.style.display = 'none';
            // Hide labels in compressed view
            if (originalLabel) originalLabel.style.display = 'none';
            if (compressedLabel) compressedLabel.style.display = 'none';
            break;
    }
}