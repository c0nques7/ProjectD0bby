import { useState, useEffect, useRef } from 'react';
import { GoogleOAuthProvider, GoogleLogin } from '@react-oauth/google';
import './App.css';

interface User {
  name: string;
  email: string;
  picture: string;
  has_api_key: boolean;
  api_tier: 'free' | 'indie' | 'startup' | 'pro';
  upload_count: number;
}

interface RemediationStep {
  title: string;
  description: string;
}

interface AnalysisResult {
  match_found: boolean;
  claim_risk: 'HIGH' | 'SAFE';
  match_details?: {
    title?: string;
    artist?: string;
    album?: string;
    label?: string;
    timecode?: string;
  };
  remediation?: {
    flagged_content: string;
    copyright_owner: string;
    commercial_guidelines: string;
    non_commercial_guidelines: string;
    remediation_steps: RemediationStep[];
  };
}

const API_BASE = 'http://localhost:8000';
// Dummy client ID; developers can replace this in their real Google Developer Console
const GOOGLE_CLIENT_ID = '999999-dummyclientid123.apps.googleusercontent.com';

function AppContent() {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  
  // Onboarding Wizard State
  const [onboardingStep, setOnboardingStep] = useState<1 | 2 | 3>(1);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [selectedTier, setSelectedTier] = useState<'free' | 'indie' | 'startup' | 'pro'>('free');
  const [freeTierAcknowledged, setFreeTierAcknowledged] = useState(false);
  const [isSavingKey, setIsSavingKey] = useState(false);
  
  // Audio Analysis State
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<AnalysisResult | null>(null);
  
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 1. Restore auth state from LocalStorage on mount
  useEffect(() => {
    const cachedToken = localStorage.getItem('dobby_token');
    if (cachedToken) {
      setToken(cachedToken);
      fetchUserProfile(cachedToken);
    } else {
      setIsCheckingAuth(false);
    }
  }, []);

  const fetchUserProfile = async (authToken: string) => {
    try {
      const response = await fetch(`${API_BASE}/api/users/me`, {
        headers: {
          'Authorization': `Bearer ${authToken}`
        }
      });
      if (response.ok) {
        const userData = await response.json();
        setUser(userData);
      } else {
        // Token expired or invalid
        handleLogout();
      }
    } catch (err) {
      console.error('Failed to restore user session:', err);
      handleLogout();
    } finally {
      setIsCheckingAuth(false);
    }
  };

  const handleLogout = () => {
    setUser(null);
    setToken(null);
    localStorage.removeItem('dobby_token');
    setSelectedFile(null);
    setAnalysisResult(null);
    setErrorMessage(null);
  };

  // 2. Auth handlers
  const handleGoogleSuccess = async (credentialResponse: any) => {
    setErrorMessage(null);
    const idToken = credentialResponse.credential;
    if (!idToken) return;

    await authenticateWithBackend(idToken);
  };

  const authenticateWithBackend = async (idToken: string) => {
    try {
      const response = await fetch(`${API_BASE}/api/auth/google`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ token: idToken })
      });

      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.detail || 'Google Auth verification failed');
      }

      const data = await response.json();
      setToken(data.access_token);
      setUser(data.user);
      localStorage.setItem('dobby_token', data.access_token);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to authenticate. Please try again.');
    }
  };

  const handleMockLogin = async () => {
    // Allows full prototype demo/testing without Google Console configuration
    await authenticateWithBackend('mock_token_123');
  };

  // 3. Save API Key Walkthrough Handlers
  const handleSaveApiKey = async () => {
    if (!token) return;
    if (selectedTier === 'free' && !freeTierAcknowledged) {
      setErrorMessage('You must acknowledge the free tier submission limit to proceed.');
      return;
    }
    setErrorMessage(null);
    setIsSavingKey(true);

    try {
      const response = await fetch(`${API_BASE}/api/users/api-key`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ api_key: apiKeyInput, api_tier: selectedTier })
      });

      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.detail || 'Failed to save API key');
      }

      setUser(prev => prev ? { ...prev, has_api_key: true, api_tier: selectedTier, upload_count: 0 } : null);
    } catch (err: any) {
      setErrorMessage(err.message);
    } finally {
      setIsSavingKey(false);
    }
  };

  const handleResetApiKey = async () => {
    if (!token) return;
    if (!window.confirm('Are you sure you want to change your AudD API key?')) return;
    setErrorMessage(null);

    try {
      const response = await fetch(`${API_BASE}/api/users/api-key`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });
      if (response.ok) {
        setUser(prev => prev ? { ...prev, has_api_key: false } : null);
        setOnboardingStep(1);
        setApiKeyInput('');
        setAnalysisResult(null);
        setSelectedFile(null);
      }
    } catch (err: any) {
      setErrorMessage('Failed to reset key.');
    }
  };

  // 4. Drag & Drop File Upload Handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    setErrorMessage(null);

    const file = e.dataTransfer.files[0];
    validateAndSetFile(file);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMessage(null);
    const file = e.target.files?.[0];
    if (file) {
      validateAndSetFile(file);
    }
  };

  const validateAndSetFile = (file: File) => {
    if (!file.type.startsWith('audio/')) {
      setErrorMessage('Invalid file type. Please select an audio file (MP3, WAV, FLAC, etc.)');
      return;
    }
    // Limit to 15MB to match backend
    if (file.size > 15 * 1024 * 1024) {
      setErrorMessage('File too large. Maximum supported audio file size is 15MB.');
      return;
    }
    setSelectedFile(file);
    setAnalysisResult(null);
  };

  const triggerFileSelect = () => {
    fileInputRef.current?.click();
  };

  // 5. Submit Audio for Analysis
  const handleAnalyzeAudio = async () => {
    if (!token || !selectedFile) return;
    setErrorMessage(null);
    setIsAnalyzing(true);
    setAnalysisResult(null);

    const formData = new FormData();
    formData.append('file', selectedFile);

    try {
      const response = await fetch(`${API_BASE}/api/analyze`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      });

      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.detail || 'Audio analysis failed.');
      }

      const result = await response.json();
      setAnalysisResult(result);
      if (result.upload_count !== undefined && result.api_tier !== undefined) {
        setUser(prev => prev ? { ...prev, upload_count: result.upload_count, api_tier: result.api_tier } : null);
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'An unexpected error occurred during audio recognition.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  // Render Logic
  if (isCheckingAuth) {
    return (
      <div className="loading-card" style={{ margin: '20vh auto', maxWidth: '400px' }}>
        <div className="equalizer">
          <div className="eq-bar"></div>
          <div className="eq-bar"></div>
          <div className="eq-bar"></div>
        </div>
        <div className="loading-text">Loading Dobby Session...</div>
      </div>
    );
  }

  const TIER_LIMITS = { free: 300, indie: 1000, startup: 100000, pro: 200000 };

  // Block dashboard and show full-screen overlay if user has reached their submission limit
  if (user && user.has_api_key && user.upload_count >= (TIER_LIMITS[user.api_tier] || 300)) {
    return (
      <div className="app-container">
        <header className="app-header">
          <div className="logo-section">
            <span className="logo-icon">Dobby</span>
            <span style={{ fontSize: '0.75rem', background: '#2c2842', padding: '0.2rem 0.5rem', borderRadius: '4px', fontWeight: 600 }}>ALPHA</span>
          </div>
          <div className="user-profile animate-fade">
            <img src={user.picture} alt={user.name} className="profile-pic" />
            <div className="profile-info">
              <span className="profile-name">{user.name}</span>
              <button onClick={handleLogout} className="logout-btn">Sign Out</button>
            </div>
          </div>
        </header>

        <main className="app-main">
          <div className="wizard-card animate-slide" style={{ textAlign: 'center', padding: '4rem 2rem', border: '1px solid #ef4444' }}>
            <div style={{ fontSize: '4rem', marginBottom: '1.5rem' }}>🛑</div>
            <h2 style={{ fontSize: '1.75rem', fontWeight: 800, color: '#ef4444', marginBottom: '1rem' }}>Submission Limit Reached!</h2>
            <p className="step-text" style={{ maxWidth: '500px', margin: '0 auto 2.5rem', lineHeight: 1.6 }}>
              You have completed all <strong>{user.upload_count}</strong> of <strong>{TIER_LIMITS[user.api_tier]}</strong> submissions allowed on your <strong>{user.api_tier.toUpperCase()}</strong> tier key. 
              The application has stopped functioning for this key. Please purchase an upgraded plan through AudD to continue analyzing tracks.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxWidth: '320px', margin: '0 auto' }}>
              <a 
                href="https://audd.io/#pricing" 
                target="_blank" 
                rel="noopener noreferrer" 
                className="btn-primary"
                style={{ display: 'inline-block', textDecoration: 'none', textAlign: 'center', padding: '0.75rem' }}
              >
                Purchase AudD Plan ↗
              </a>
              <button onClick={handleResetApiKey} className="btn-secondary">
                Change API Key Settings
              </button>
            </div>
          </div>
        </main>

        <footer className="app-footer">
          <p>© 2026 Dobby Music Platform. Open-source, free, and secure.</p>
          <p style={{ marginTop: '0.25rem', color: '#4b5563' }}>Powered by AudD Audio Recognition Service.</p>
        </footer>
      </div>
    );
  }

  return (
    <div className="app-container">
      {/* Header */}
      <header className="app-header">
        <div className="logo-section">
          <span className="logo-icon">Dobby</span>
          <span style={{ fontSize: '0.75rem', background: '#2c2842', padding: '0.2rem 0.5rem', borderRadius: '4px', fontWeight: 600 }}>ALPHA</span>
        </div>
        {user && (
          <div className="user-profile animate-fade">
            <img src={user.picture} alt={user.name} className="profile-pic" />
            <div className="profile-info">
              <span className="profile-name">{user.name}</span>
              <button onClick={handleLogout} className="logout-btn">Sign Out</button>
            </div>
          </div>
        )}
      </header>

      {/* Main Container */}
      <main className="app-main">
        {errorMessage && <div className="error-banner animate-slide">{errorMessage}</div>}

        {!user ? (
          /* 1. LANDING & LOGIN VIEW */
          <div className="hero-section animate-slide">
            <h1 className="hero-title">Copyright Analysis For Independent Artists</h1>
            <p className="hero-subtitle">
              Submit your music, analyze audio waveforms, and determine if your production is subject to automatic copyright claims before you publish.
            </p>
            <div className="auth-card" style={{ marginTop: '3rem' }}>
              <h2 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '1rem' }}>Get Started with Dobby</h2>
              <p className="step-text" style={{ fontSize: '0.875rem' }}>Login securely with your Google account to manage your analysis parameters.</p>
              <div className="auth-button-container">
                <GoogleLogin 
                  onSuccess={handleGoogleSuccess} 
                  onError={() => setErrorMessage('Google Login failed. Please try again.')}
                  theme="filled_blue"
                />
              </div>
              <div style={{ marginTop: '2rem', borderTop: '1px solid #2c2842', paddingTop: '1.5rem' }}>
                <button onClick={handleMockLogin} className="btn-secondary" style={{ maxWidth: '300px' }}>
                  ⚡ Bypass Auth (Demo Mode)
                </button>
              </div>
            </div>
          </div>
        ) : !user.has_api_key ? (
          /* 2. ONBOARDING API KEY WIZARD */
          <div className="wizard-card animate-slide">
            <h2 className="wizard-title">AudD Key Setup Walkthrough</h2>
            <div className="stepper">
              <div className={`step-indicator ${onboardingStep === 1 ? 'active' : onboardingStep > 1 ? 'completed' : ''}`}>
                <div className="step-number">1</div>
                <div className="step-label">Register</div>
              </div>
              <div className={`step-indicator ${onboardingStep === 2 ? 'active' : onboardingStep > 2 ? 'completed' : ''}`}>
                <div className="step-number">2</div>
                <div className="step-label">Copy Token</div>
              </div>
              <div className={`step-indicator ${onboardingStep === 3 ? 'active' : onboardingStep > 3 ? 'completed' : ''}`}>
                <div className="step-number">3</div>
                <div className="step-label">Save Securely</div>
              </div>
            </div>

            <div className="step-content">
              {onboardingStep === 1 && (
                <div className="animate-fade">
                  <h3>Step 1: Create a Free AudD Account</h3>
                  <p className="step-text">
                    Dobby is entirely open-source and respects your privacy, allowing you to use your own personal API key.
                    AudD provides 300 free requests to get started.
                  </p>
                  <p className="step-text">
                    Click the link below to open AudD's official developer site in a new tab, sign up, and return here.
                  </p>
                  <a href="https://audd.io/" target="_blank" rel="noopener noreferrer" className="external-link">
                    Open AudD.io Portal ↗
                  </a>
                </div>
              )}

              {onboardingStep === 2 && (
                <div className="animate-fade">
                  <h3>Step 2: Copy Your API Token</h3>
                  <p className="step-text">
                    Once registered on AudD, log into your personal developer dashboard.
                  </p>
                  <p className="step-text">
                    Locate the field named <strong>"api_token"</strong> or <strong>"API Key"</strong> on the main panel and copy the string value to your clipboard.
                  </p>
                </div>
              )}

              {onboardingStep === 3 && (
                <div className="animate-fade">
                  <h3>Step 3: Securely Save Key in Dobby</h3>
                  <p className="step-text">
                    Paste your copied AudD API key and select your plan tier below.
                  </p>
                  <div className="key-input-container">
                    <label style={{ fontSize: '0.75rem', fontWeight: 600, color: '#a358ff' }}>AUDD API KEY</label>
                    <input 
                      type="password" 
                      placeholder="Paste your API token here" 
                      className="key-input"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                    />
                  </div>

                  <div className="key-input-container" style={{ marginTop: '1.5rem' }}>
                    <label style={{ fontSize: '0.75rem', fontWeight: 600, color: '#a358ff' }}>SELECT YOUR API KEY TIER</label>
                    <select 
                      className="key-input" 
                      value={selectedTier} 
                      onChange={(e) => setSelectedTier(e.target.value as any)}
                      style={{ cursor: 'pointer' }}
                    >
                      <option value="free">Free - 300 submissions (Does not reset)</option>
                      <option value="indie">Indie - 1,000 monthly submissions</option>
                      <option value="startup">Startup - 100k monthly submissions</option>
                      <option value="pro">Pro - 200k monthly submissions</option>
                    </select>
                  </div>

                  {selectedTier === 'free' && (
                    <div style={{ marginTop: '1.5rem', background: 'rgba(239, 68, 68, 0.05)', border: '1px solid rgba(239, 68, 68, 0.15)', borderRadius: '8px', padding: '1rem' }} className="animate-fade">
                      <label style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', cursor: 'pointer', fontSize: '0.85rem', color: '#f3f2f8', lineHeight: 1.5 }}>
                        <input 
                          type="checkbox" 
                          checked={freeTierAcknowledged} 
                          onChange={(e) => setFreeTierAcknowledged(e.target.checked)}
                          style={{ marginTop: '0.2rem', cursor: 'pointer' }}
                        />
                        <span>
                          I acknowledge that the free tier of the API key only allows for 300 submissions, and understand that the app will stop functioning once I reach this limit, and I will need to purchase a plan through AudD.
                        </span>
                      </label>
                    </div>
                  )}

                  <p className="step-text" style={{ fontSize: '0.75rem', marginTop: '1.5rem', fontStyle: 'italic' }}>
                    🔒 Security note: Your key is symmetrically encrypted on the server using AES-256 (Fernet) with a server-side salt. It is never exposed, logged, or saved in plain text.
                  </p>
                </div>
              )}
            </div>

            <div className="wizard-footer">
              {onboardingStep > 1 && (
                <button onClick={() => setOnboardingStep((prev) => (prev - 1) as any)} className="btn-secondary">
                  Back
                </button>
              )}
              {onboardingStep < 3 ? (
                <button onClick={() => setOnboardingStep((prev) => (prev + 1) as any)} className="btn-primary">
                  Next Step
                </button>
              ) : (
                <button 
                  onClick={handleSaveApiKey} 
                  disabled={!apiKeyInput.trim() || isSavingKey || (selectedTier === 'free' && !freeTierAcknowledged)} 
                  className="btn-primary"
                >
                  {isSavingKey ? 'Encrypting & Saving...' : 'Complete Walkthrough & Save'}
                </button>
              )}
            </div>
          </div>
        ) : (
          /* 3. CORE FILE UPLOAD & RESULTS DASHBOARD */
          <div className="dashboard-container animate-slide">
            <div className="user-status-strip animate-fade" style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span>🔒 Secure AES Connection</span>
                <span style={{ color: '#2c2842' }}>|</span>
                <span>Tier: <strong style={{ color: '#a358ff', textTransform: 'uppercase' }}>{user.api_tier}</strong></span>
                <span style={{ color: '#2c2842' }}>|</span>
                <span>Remaining Submissions: <strong style={{ color: '#00d2ff' }}>{Math.max(0, TIER_LIMITS[user.api_tier] - user.upload_count)}</strong> / {TIER_LIMITS[user.api_tier]}</span>
              </div>
              <span onClick={handleResetApiKey} className="reset-key-link">Change API Key</span>
            </div>

            {!isAnalyzing && !analysisResult && (
              <div className="animate-fade">
                <div 
                  className={`upload-zone ${isDragging ? 'dragging' : ''}`}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  onClick={triggerFileSelect}
                >
                  <div className="upload-icon">🎵</div>
                  <h3 className="upload-title">Drag & Drop your track</h3>
                  <p className="upload-subtitle">Supports MP3, WAV, FLAC, AAC (Max 15MB)</p>
                  <button className="btn-secondary" style={{ marginTop: '1.5rem', maxWidth: '200px' }}>
                    Select Audio File
                  </button>
                  <input 
                    type="file" 
                    accept="audio/*" 
                    ref={fileInputRef} 
                    onChange={handleFileSelect} 
                    style={{ display: 'none' }}
                  />
                </div>

                {selectedFile && (
                  <div className="animate-slide" style={{ marginTop: '2rem', background: '#161421', border: '1px solid #2c2842', padding: '1.25rem', borderRadius: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <span style={{ fontSize: '1.5rem' }}>🎧</span>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>{selectedFile.name}</div>
                        <div style={{ fontSize: '0.75rem', color: '#9ca3af' }}>{(selectedFile.size / (1024 * 1024)).toFixed(2)} MB</div>
                      </div>
                    </div>
                    <button onClick={handleAnalyzeAudio} className="btn-primary" style={{ width: 'auto' }}>
                      Analyze for Claims
                    </button>
                  </div>
                )}
              </div>
            )}

            {isAnalyzing && (
              /* ACTIVE WAVE EQUALIZER LOADING STATE */
              <div className="loading-card animate-fade">
                <div className="equalizer">
                  <div className="eq-bar"></div>
                  <div className="eq-bar"></div>
                  <div className="eq-bar"></div>
                  <div className="eq-bar"></div>
                  <div className="eq-bar"></div>
                  <div className="eq-bar"></div>
                  <div className="eq-bar"></div>
                </div>
                <div className="loading-text">Analyzing Audio Signature...</div>
                <p className="upload-subtitle">Checking AudD index and calculating copyright claim index.</p>
              </div>
            )}

            {analysisResult && (
              /* RESULTS VIEWER WITH REMEDIATION STEPS */
              <div className="results-card animate-slide">
                <div className="results-header">
                  <div className="results-title">Analysis Results</div>
                  <div className={`risk-badge ${analysisResult.claim_risk === 'HIGH' ? 'high' : 'safe'}`}>
                    Claim Risk: {analysisResult.claim_risk}
                  </div>
                </div>

                <div className="results-body">
                  {!analysisResult.match_found ? (
                    <div className="safe-message-container animate-fade">
                      <div className="safe-icon">🛡️</div>
                      <h3 className="safe-title">No Matches Detected</h3>
                      <p className="safe-text">
                        No audio fingerprint matches were found in AudD's indexes. 
                        Your production does not currently trigger automated content ID claims for known global commercial catalogs.
                      </p>
                      <button onClick={() => setAnalysisResult(null)} className="btn-secondary" style={{ marginTop: '2rem', maxWidth: '200px' }}>
                        Scan Another File
                      </button>
                    </div>
                  ) : (
                    <div className="animate-fade" style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
                      <div className="meta-grid">
                        <div className="meta-item">
                          <span className="meta-label">Matched Track</span>
                          <span className="meta-value">{analysisResult.match_details?.title}</span>
                        </div>
                        <div className="meta-item">
                          <span className="meta-label">Original Artist</span>
                          <span className="meta-value">{analysisResult.match_details?.artist}</span>
                        </div>
                        <div className="meta-item">
                          <span className="meta-label">Album</span>
                          <span className="meta-value">{analysisResult.match_details?.album || 'N/A'}</span>
                        </div>
                        <div className="meta-item">
                          <span className="meta-label">Copyright Holder / Label</span>
                          <span className="meta-value">{analysisResult.match_details?.label || 'N/A'}</span>
                        </div>
                      </div>

                      <div className="remediation-section">
                        <h3 className="remediation-title">Copyright Remediation & Fair Use Guide</h3>
                        
                        <div className="guidelines-box">
                          <h4>Commercial vs Non-Commercial Context</h4>
                          <p className="guidelines-text">
                            <strong>{analysisResult.remediation?.commercial_guidelines}</strong>
                          </p>
                          <p className="guidelines-text" style={{ marginTop: '1rem' }}>
                            <strong>{analysisResult.remediation?.non_commercial_guidelines}</strong>
                          </p>
                        </div>

                        <div className="remediation-list">
                          <h4 style={{ margin: '0 0 0.5rem 0', fontSize: '0.95rem', color: '#f3f2f8' }}>Recommended Actions for Safe Publication:</h4>
                          {analysisResult.remediation?.remediation_steps.map((step, idx) => (
                            <div key={idx} className="remediation-item">
                              <div className="remediation-item-title">{idx + 1}. {step.title}</div>
                              <div className="remediation-item-desc">{step.description}</div>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
                        <button onClick={() => setAnalysisResult(null)} className="btn-secondary">
                          Scan Another File
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="app-footer">
        <p>© 2026 Dobby Music Platform. Open-source, free, and secure.</p>
        <p style={{ marginTop: '0.25rem', color: '#4b5563' }}>Powered by AudD Audio Recognition Service.</p>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
      <AppContent />
    </GoogleOAuthProvider>
  );
}
