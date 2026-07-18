import os
import httpx
from contextlib import asynccontextmanager
from fastapi import FastAPI, Depends, HTTPException, status, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel
from sqlalchemy.orm import Session

import models
import security
from database import engine, Base, get_db

# Create DB tables
Base.metadata.create_all(bind=engine)

@asynccontextmanager
async def lifespan(app: FastAPI):
    yield

app = FastAPI(
    title="Dobby API",
    description="Backend service for Dobby Music Analysis Platform",
    version="1.0.0",
    lifespan=lifespan
)

# CORS setup
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # For development; restrict in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="token", auto_error=False)

# Pydantic Schemas
class GoogleLoginRequest(BaseModel):
    token: str

class ApiKeyRequest(BaseModel):
    api_key: str
    api_tier: str  # free, indie, startup, pro

async def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing authentication token"
        )
    
    payload = security.decode_access_token(token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token"
        )
    
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token payload missing user ID"
        )
        
    user = db.query(models.User).filter(models.User.id == int(user_id)).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found"
        )
    return user

@app.post("/api/auth/google")
async def google_auth(request: GoogleLoginRequest, db: Session = Depends(get_db)):
    # 1. Verify Google token
    google_token = request.token
    
    # Standard development mock token support
    if google_token == "mock_token_123" or os.getenv("BYPASS_GOOGLE_AUTH", "true").lower() == "true":
        # Simulate Google User Info
        email = "dobby_test_user@example.com"
        google_id = "mock_google_id_999"
        name = "Dobby Test User"
        picture = "https://placekitten.com/200/200"
    else:
        # Call Google API/OIDC endpoint to verify the OIDC token locally
        async with httpx.AsyncClient() as client:
            try:
                # 1. Fetch Google's public certificates (JWKS) following OIDC
                certs_resp = await client.get("https://www.googleapis.com/oauth2/v3/certs")
                if certs_resp.status_code != 200:
                    raise ValueError("Failed to fetch Google OIDC certificates")
                jwks = certs_resp.json()
                
                # 2. Decode and cryptographically verify signature against Google's JWKS
                from authlib.jose import jwt
                claims = jwt.decode(google_token, jwks)
                claims.validate()  # Validates exp and standard claims
                
                # 3. Validate OIDC spec standard claims
                if claims.get("iss") not in ["https://accounts.google.com", "accounts.google.com"]:
                    raise ValueError("OIDC Issuer verification failed")
                
                email = claims.get("email")
                google_id = claims.get("sub")
                name = claims.get("name")
                picture = claims.get("picture")
            except Exception as e:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail=f"OIDC Token verification failed: {str(e)}"
                )

    # 2. Find or create user
    user = db.query(models.User).filter(models.User.google_id == google_id).first()
    if not user:
        user = models.User(
            google_id=google_id,
            email=email,
            name=name,
            picture=picture
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    # 3. Create Access Token
    access_token = security.create_access_token(data={"sub": str(user.id)})
    
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "user": {
            "email": user.email,
            "name": user.name,
            "picture": user.picture,
            "has_api_key": bool(user.encrypted_api_key),
            "api_tier": user.api_tier,
            "upload_count": user.upload_count
        }
    }

@app.get("/api/users/me")
async def get_me(current_user: models.User = Depends(get_current_user)):
    return {
        "email": current_user.email,
        "name": current_user.name,
        "picture": current_user.picture,
        "has_api_key": bool(current_user.encrypted_api_key),
        "api_tier": current_user.api_tier,
        "upload_count": current_user.upload_count
    }

@app.post("/api/users/api-key")
async def save_api_key(request: ApiKeyRequest, current_user: models.User = Depends(get_current_user), db: Session = Depends(get_db)):
    # Validate the structure of the key briefly
    key = request.api_key.strip()
    if not key:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="API Key cannot be empty"
        )
    
    tier = request.api_tier.strip().lower()
    if tier not in ["free", "indie", "startup", "pro"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid API tier. Supported tiers: free, indie, startup, pro"
        )
    
    # Encrypt the key using AES
    current_user.encrypted_api_key = security.encrypt_api_key(key)
    current_user.api_tier = tier
    current_user.upload_count = 0  # Reset counter when saving a new key configuration
    db.commit()
    
    return {"message": "API key encrypted and saved successfully"}

@app.delete("/api/users/api-key")
async def delete_api_key(current_user: models.User = Depends(get_current_user), db: Session = Depends(get_db)):
    current_user.encrypted_api_key = None
    db.commit()
    return {"message": "API key deleted successfully"}

@app.post("/api/analyze")
async def analyze_audio(file: UploadFile = File(...), current_user: models.User = Depends(get_current_user), db: Session = Depends(get_db)):
    # 1. Verify user has saved an API key
    if not current_user.encrypted_api_key:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="AudD API Key not configured. Please complete the setup walkthrough in your settings."
        )
        
    # Enforce tier upload limits
    tier_limits = {"free": 300, "indie": 1000, "startup": 100000, "pro": 200000}
    limit = tier_limits.get(current_user.api_tier, 300)
    if current_user.upload_count >= limit:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"LIMIT_REACHED: You have reached the submission limit of {limit} for your '{current_user.api_tier}' tier. Please upgrade your plan with AudD."
        )
    
    # Decrypt key
    try:
        audd_api_key = security.decrypt_api_key(current_user.encrypted_api_key)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to decrypt your API key. Please re-enter it."
        )
    
    # 2. Limit file sizes to prevent DoS (max 15MB)
    MAX_FILE_SIZE = 15 * 1024 * 1024
    content = await file.read()
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="File size exceeds the 15MB limit."
        )
    
    # Reset file pointer after reading size
    await file.seek(0)
    
    # 3. Send to AudD API
    async with httpx.AsyncClient() as client:
        try:
            # We pass the file stream and form parameters to AudD
            response = await client.post(
                "https://api.audd.io/",
                data={
                    "api_token": audd_api_key,
                    "return": "apple_music,spotify,deezer"
                },
                files={"file": (file.filename, file.file, file.content_type)},
                timeout=30.0
            )
        except httpx.TimeoutException:
            raise HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                detail="AudD API connection timed out. Please try again."
            )
        except Exception as e:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Failed to reach AudD API: {str(e)}"
            )
            
    if response.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AudD API returned error status: {response.status_code}"
        )
        
    audd_result = response.json()
    
    # Check if AudD successfully processed but returned an internal API error
    if audd_result.get("status") == "error":
        error_msg = audd_result.get("error", {}).get("error_message", "Unknown AudD error")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"AudD API Error: {error_msg}"
        )
        
    result = audd_result.get("result")
    
    # 4. Construct response & Remediation Guidance
    match_found = result is not None
    
    remediation = None
    if match_found:
        title = result.get("title", "Unknown Track")
        artist = result.get("artist", "Unknown Artist")
        album = result.get("album", "Unknown Album")
        label = result.get("label", "Unknown Label")
        
        remediation = {
            "flagged_content": f"'{title}' by {artist} (Album: {album})",
            "copyright_owner": label if label else f"{artist} or their represented record label",
            "commercial_guidelines": (
                "For Commercial Use:\n"
                "- You CANNOT distribute or monetize this song without explicit licensing.\n"
                "- Doing so will likely result in a copyright claim, monetization redirect, or a DMCA takedown notice.\n"
                "- Action: You must contact the copyright owner or licensing agencies (e.g., Easy Song, HFA) to acquire a mechanical/sync license."
            ),
            "non_commercial_guidelines": (
                "For Non-Commercial/Fair Use:\n"
                "- Many platforms (like YouTube) may still flag this content. YouTube may automatically apply a 'Content ID' claim, which redirects ad revenue to the copyright owner, but allows the video to remain up.\n"
                "- Action: Provide clear, structured attribution in your metadata and description to be respectful, though note this does NOT legally bypass copyright laws."
            ),
            "remediation_steps": [
                {
                    "title": "Provide Proper Attribution",
                    "description": f"Include exact credits in your publication description: 'Contains audio from \"{title}\" by {artist}, courtesy of {label if label else 'the respective owners'}'."
                },
                {
                    "title": "Contact the Copyright Owner",
                    "description": f"Reach out to {label if label else artist}'s licensing department or their publishing distributor to request permissions or a custom sync/sampling license."
                },
                {
                    "title": "Use Royalty-Free Alternatives or Sample Re-creation",
                    "description": "If licensing is unavailable or too expensive, consider substituting the flagged portion with royalty-free samples or re-recording/interpolating the section to create a unique version."
                }
            ]
        }
        
    # Increment user upload counter upon successful analysis
    current_user.upload_count += 1
    db.commit()
    db.refresh(current_user)
        
    return {
        "match_found": match_found,
        "claim_risk": "HIGH" if match_found else "SAFE",
        "match_details": result,
        "remediation": remediation,
        "upload_count": current_user.upload_count,
        "api_tier": current_user.api_tier
    }
