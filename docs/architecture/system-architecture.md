# FTREE System Architecture v1.0

## Architecture Style
Modular, evidence-driven, provider-independent.

## Initial Logical Layers

1. Presentation Layer
   - Android-first Progressive Web App

2. Application Layer
   - Knowledge Engine
   - Evidence Engine
   - Why Engine
   - Engineering Engine

3. Data Layer
   - PostgreSQL
   - Research metadata
   - Evidence records
   - Experiment results

4. AI Integration Layer
   - Provider abstraction
   - Model metadata
   - Source retrieval
   - Human validation

5. Infrastructure Layer
   - GitHub
   - Termux
   - Optional cloud development
   - Static web hosting

## Initial Technology Candidates
- Frontend: React + TypeScript
- Database: PostgreSQL
- Backend services: Supabase (subject to security review)
- Version control: Git
- Development: Termux and optional Codespaces

## Security Requirements
- Least privilege
- Secret management
- Authentication and authorization
- Database Row Level Security
- Input validation
- Audit logging
- Backup and recovery

## Architecture Status
Proposed. Not yet implemented or independently validated.
