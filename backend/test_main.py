import os
import pytest
from unittest.mock import patch, AsyncMock, MagicMock
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from database import Base, get_db
from main import app
import models
import security

SQLALCHEMY_DATABASE_URL = "sqlite:///./test_dobby.db"
engine = create_engine(SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False})
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

@pytest.fixture(scope="function")
def db_session():
    # Setup: Create tables in file-based test DB
    Base.metadata.create_all(bind=engine)
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()
        Base.metadata.drop_all(bind=engine)
        engine.dispose()  # Dispose engine connection pool to release file locks!
        # Clean up file
        if os.path.exists("./test_dobby.db"):
            try:
                os.remove("./test_dobby.db")
            except Exception:
                pass

@pytest.fixture(scope="function")
def client(db_session):
    def override_get_db():
        try:
            yield db_session
        finally:
            pass
    app.dependency_overrides[get_db] = override_get_db
    yield TestClient(app)
    app.dependency_overrides.clear()

@pytest.fixture
def auth_header(client):
    response = client.post("/api/auth/google", json={"token": "mock_token_123"})
    assert response.status_code == 200
    data = response.json()
    token = data["access_token"]
    return {"Authorization": f"Bearer {token}"}

def test_google_auth_mock(client):
    response = client.post("/api/auth/google", json={"token": "mock_token_123"})
    assert response.status_code == 200
    data = response.json()
    assert "access_token" in data
    assert data["token_type"] == "bearer"
    assert data["user"]["email"] == "dobby_test_user@example.com"
    assert data["user"]["has_api_key"] is False
    assert data["user"]["api_tier"] == "free"
    assert data["user"]["upload_count"] == 0

def test_me_endpoint(client, auth_header):
    response = client.get("/api/users/me", headers=auth_header)
    assert response.status_code == 200
    data = response.json()
    assert data["email"] == "dobby_test_user@example.com"
    assert data["has_api_key"] is False
    assert data["api_tier"] == "free"
    assert data["upload_count"] == 0

def test_save_and_delete_api_key(client, auth_header, db_session):
    # Save key with specific tier
    response = client.post(
        "/api/users/api-key", 
        json={"api_key": "test_audd_key_abc_123", "api_tier": "indie"}, 
        headers=auth_header
    )
    assert response.status_code == 200
    assert response.json()["message"] == "API key encrypted and saved successfully"
    
    # Verify in DB (must be encrypted, and tier saved)
    user = db_session.query(models.User).filter(models.User.email == "dobby_test_user@example.com").first()
    assert user is not None
    assert user.encrypted_api_key is not None
    assert user.encrypted_api_key != "test_audd_key_abc_123"
    assert user.api_tier == "indie"
    assert user.upload_count == 0
    
    # Verify decryption
    decrypted = security.decrypt_api_key(user.encrypted_api_key)
    assert decrypted == "test_audd_key_abc_123"
    
    # Check updated me endpoint
    response = client.get("/api/users/me", headers=auth_header)
    assert response.status_code == 200
    assert response.json()["has_api_key"] is True
    assert response.json()["api_tier"] == "indie"

    # Delete key
    response = client.delete("/api/users/api-key", headers=auth_header)
    assert response.status_code == 200
    
    # Check updated me endpoint again
    response = client.get("/api/users/me", headers=auth_header)
    assert response.status_code == 200
    assert response.json()["has_api_key"] is False

def test_analyze_no_api_key(client, auth_header):
    files = {"file": ("test.mp3", b"dummy audio data", "audio/mpeg")}
    response = client.post("/api/analyze", files=files, headers=auth_header)
    assert response.status_code == 400
    assert "API Key not configured" in response.json()["detail"]

@patch("httpx.AsyncClient.post")
def test_analyze_success_match(mock_post, client, auth_header):
    client.post(
        "/api/users/api-key", 
        json={"api_key": "valid_mock_key", "api_tier": "free"}, 
        headers=auth_header
    )

    mock_response = AsyncMock()
    mock_response.status_code = 200
    mock_response.json = MagicMock(return_value={
        "status": "success",
        "result": {
            "title": "Mock Song Title",
            "artist": "Mock Artist",
            "album": "Mock Album",
            "label": "Mock Records"
        }
    })
    mock_post.return_value = mock_response

    files = {"file": ("test.mp3", b"dummy audio content", "audio/mpeg")}
    response = client.post("/api/analyze", files=files, headers=auth_header)
    
    assert response.status_code == 200
    data = response.json()
    assert data["match_found"] is True
    assert data["claim_risk"] == "HIGH"
    assert data["match_details"]["title"] == "Mock Song Title"
    assert data["upload_count"] == 1
    assert data["api_tier"] == "free"

@patch("httpx.AsyncClient.post")
def test_analyze_success_safe(mock_post, client, auth_header):
    client.post(
        "/api/users/api-key", 
        json={"api_key": "valid_mock_key", "api_tier": "free"}, 
        headers=auth_header
    )

    mock_response = AsyncMock()
    mock_response.status_code = 200
    mock_response.json = MagicMock(return_value={
        "status": "success",
        "result": None
    })
    mock_post.return_value = mock_response

    files = {"file": ("test.mp3", b"dummy audio content", "audio/mpeg")}
    response = client.post("/api/analyze", files=files, headers=auth_header)
    
    assert response.status_code == 200
    data = response.json()
    assert data["match_found"] is False
    assert data["claim_risk"] == "SAFE"
    assert data["upload_count"] == 1

def test_analyze_limit_enforced(client, auth_header, db_session):
    client.post(
        "/api/users/api-key", 
        json={"api_key": "valid_mock_key", "api_tier": "free"}, 
        headers=auth_header
    )
    
    # Manually modify user's upload_count to 300 to simulate hitting limit
    user = db_session.query(models.User).filter(models.User.email == "dobby_test_user@example.com").first()
    user.upload_count = 300
    db_session.commit()
    
    # Attempt to upload 301st file
    files = {"file": ("test.mp3", b"dummy audio content", "audio/mpeg")}
    response = client.post("/api/analyze", files=files, headers=auth_header)
    
    assert response.status_code == 403
    assert "LIMIT_REACHED" in response.json()["detail"]
