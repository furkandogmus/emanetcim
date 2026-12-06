terraform {
  # 1.10: S3 backend'de `use_lockfile` (DynamoDB tablosuz kilit).
  required_version = ">= 1.10"

  # Uzak state (2026-12-06). Kova adi ve profil burada YOK: `terraform init
  # -backend-config=...` ile verilir, kurulum adimlari infra/aws/README.md
  # § Uzak state. Workspace'ler `env:/<workspace>/stack/terraform.tfstate` altina yazilir.
  backend "s3" {
    key          = "stack/terraform.tfstate"
    region       = "eu-central-1"
    encrypt      = true
    use_lockfile = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    # Cloudflare'in yayinladigi edge aralik listesini plan aninda okumak icin.
    # Listeyi elle gomsek sessizce bayatlar: Cloudflare yeni bir aralik
    # eklediginde o edge'lerden gelen ziyaretciler engellenir ve bunu kimse
    # fark etmez. Dinamik okumada ise fetch bozulursa plan SESLI patlar.
    http = {
      source  = "hashicorp/http"
      version = "~> 3.4"
    }
  }
}

provider "aws" {
  region  = var.region
  profile = var.aws_profile

  default_tags {
    tags = {
      Project   = "bagajpark-aws-test"
      ManagedBy = "terraform"
      Stack     = "stack"
    }
  }
}
