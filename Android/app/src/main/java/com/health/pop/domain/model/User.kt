package com.health.pop.domain.model

data class User(
    val id: String,
    val email: String,
    val fullName: String,
    val role: String = "STUDENT",
    val phoneNumber: String? = null,
    val phoneVerified: Boolean = false
)
