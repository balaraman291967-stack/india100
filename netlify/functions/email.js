
exports.handler = async (event, context) => {
  // Set CORS headers
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
  };

  // Handle preflight requests
  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 200,
      headers,
      body: ''
    };
  }

  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: 'Method not allowed' })
    };
  }

  try {
    // Parse request body
    const formData = JSON.parse(event.body);

    // Validate required environment variables
    if (!process.env.EMAILJS_PUBLIC_KEY || !process.env.EMAILJS_SERVICE_ID || !process.env.EMAILJS_TEMPLATE_ID) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({
          error: 'Email service not configured'
        })
      };
    }

    // Validate form data
    if (!formData.user_name || !formData.user_email || !formData.subject || !formData.message) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({
          error: 'Missing required fields'
        })
      };
    }

    // Send email using EmailJS REST API
    const emailjsResponse = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        service_id: process.env.EMAILJS_SERVICE_ID,
        template_id: process.env.EMAILJS_TEMPLATE_ID,
        user_id: process.env.EMAILJS_PUBLIC_KEY,
        template_params: {
          user_name: formData.user_name,
          user_email: formData.user_email,
          subject: formData.subject || 'Contact Form Submission',
          message: formData.message,
          timestamp: formData.timestamp || new Date().toLocaleString()
        }
      })
    });

    if (emailjsResponse.ok) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          success: true,
          message: 'Email sent successfully'
        })
      };
    } else {
      const errorText = await emailjsResponse.text();
      console.error('EmailJS API error:', errorText);
      
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({
          error: 'Failed to send email'
        })
      };
    }

  } catch (error) {
    console.error('Email function error:', error);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: 'Internal server error'
      })
    };
  }
};
