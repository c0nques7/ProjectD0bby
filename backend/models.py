from sqlalchemy import Column, Integer, String
from database import Base

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    google_id = Column(String, unique=True, index=True, nullable=False)
    email = Column(String, unique=True, index=True, nullable=False)
    name = Column(String, nullable=True)
    picture = Column(String, nullable=True)
    encrypted_api_key = Column(String, nullable=True)  # Securely encrypted AudD API Key
    api_tier = Column(String, default="free", nullable=False)  # free, indie, startup, pro
    upload_count = Column(Integer, default=0, nullable=False)  # total number of successful uploads/analyses
